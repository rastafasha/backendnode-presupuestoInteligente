const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const Usuario = require('../models/usuario');
const { desencriptar } = require('../helpers/cryptoHelper');
const { procesarSolicitudEntrante } = require('../controllers/cotizacionController');

let ioInstance;
// Mapa de conexiones activas: Map<usuarioIdString, { client, timerReconexion, activo }>
const clientesImapActivos = new Map();

const detenerLectorUsuario = async (usuarioId) => {
    const uid = usuarioId.toString();
    const registro = clientesImapActivos.get(uid);
    if (!registro) return;

    registro.activo = false;
    if (registro.timerReconexion) clearTimeout(registro.timerReconexion);
    if (registro.client) {
        try { await registro.client.logout(); } catch (e) { }
    }
    clientesImapActivos.delete(uid);
    console.log(`🛑 [IMAP MULTIUSUARIO]: Lector detenido para usuario [${uid}]`);
};

const iniciarLectorUsuario = async (usuario) => {
    const uid = usuario._id.toString();

    // Si ya tenía una conexión abierta (ej. actualizó su clave), la cerramos primero
    await detenerLectorUsuario(uid);

    if (!usuario.configCorreo?.activo || !usuario.configCorreo?.emailOperativo || !usuario.configCorreo?.appPassword) {
        return;
    }

    const estadoUsuario = { client: null, timerReconexion: null, activo: true };
    clientesImapActivos.set(uid, estadoUsuario);

    const conectarYEscuchar = async () => {
        if (!estadoUsuario.activo) return;

        let passwordPlana;
        try {
            passwordPlana = desencriptar(usuario.configCorreo.appPassword);
        } catch (err) {
            console.error(`❌ [IMAP ${usuario.configCorreo.emailOperativo}]: Error desencriptando clave.`);
            return;
        }

        // 1. Limpiamos el host por si en BD se guardó con https://
        let hostLimpio = (usuario.configCorreo.hostImap || 'imap.gmail.com')
            .replace(/^https?:\/\//i, '')
            .replace(/\/.*$/, '')
            .trim();

        if (!hostLimpio || hostLimpio === 'gmail.com') {
            hostLimpio = 'imap.gmail.com';
        }
        const client = new ImapFlow({
            host: hostLimpio, // <--- Ahora será 'https://gmail.com'
            port: usuario.configCorreo.puertoImap || 993,
            secure: true,
            auth: {
                user: usuario.configCorreo.emailOperativo,
                pass: passwordPlana
            },
            logger: false
        });

        estadoUsuario.client = client;

        client.on('error', (err) => {
            console.error(`⚠️ [IMAP ${usuario.configCorreo.emailOperativo}]: Parpadeo de red:`, err.message);
        });



        // Función auxiliar para procesar correos no leídos
                // Función auxiliar para procesar correos no leídos
        const revisarBandeja = async () => {
            try {
                let listaMensajes = await client.search({ seen: false });
                if (!listaMensajes || listaMensajes.length === 0) return;

                // Revisamos los últimos no leídos
                const recientes = listaMensajes.slice(-3);

                for (const seqId of recientes) {
                    let correoCrudo = await client.fetchOne(seqId, { source: true });
                    let correoParseado = await simpleParser(correoCrudo.source);

                    const remitenteEmail = (correoParseado.from?.value?.[0]?.address || '').toLowerCase();
                    const asunto = correoParseado.subject || '';
                    const cuerpoTexto = correoParseado.text || '';
                    const textoCompleto = `${asunto} ${cuerpoTexto}`.toLowerCase();

                    // 1. Ignorar remitentes automáticos, newsletters y alertas de empleo
                    const remitentesIgnorados = [
                        'noreply', 'no-reply', 'donotreply', 'mailer-daemon',
                        'linkedin.com', 'facebookmail.com', 'instagram.com',
                        'tiktok.com', 'google.com', 'mercadolibre.com', 'newsletter', 'updates-noreply'
                    ];

                    if (remitentesIgnorados.some(bloqueado => remitenteEmail.includes(bloqueado))) {
                        console.log(`🚫 [IMAP]: Correo automático ignorado de ${remitenteEmail}`);
                        continue; // Aquí sí usamos continue porque estamos dentro del bucle for
                    }

                    // 2. Evitar falsos positivos como "Solicitud sencilla" de LinkedIn
                    const textoLimpioParaFiltro = textoCompleto.replace(/solicitud sencilla/g, '');

                    const palabrasClave = [
                        'cotizacion', 'cotización', 'cotizaciones', 'cotizar', 'cotízame', 'cotizame', 'cotizo',
                        'presupuesto', 'presupuestos', 'presupuestar', 'presupuestame',
                        'solicitud', 'solicitudes', 'solicitar', 'requerimiento', 'requiero', 'comprar'
                    ];

                    if (palabrasClave.some(palabra => textoLimpioParaFiltro.includes(palabra))) {
                        console.log(`📩 [IMAP ${usuario.configCorreo.emailOperativo}]: Solicitud de ${correoParseado.from.text}`);

                        const payloadInicial = {
                            usuarioId: uid,
                            nombreCliente: correoParseado.from.value[0]?.name || 'Cliente por Correo',
                            telefono: undefined,
                            correo: correoParseado.from.value[0]?.address,
                            mensajeOriginal: cuerpoTexto || asunto,
                            canalEntrada: 'correo',
                            tituloAsunto: asunto || 'Solicitud de Presupuesto',
                            fechaOriginal: correoParseado.date || new Date()
                        };

                        await procesarSolicitudEntrante(payloadInicial, ioInstance);
                        await client.messageFlagsAdd(seqId, ['\\Seen']);
                    } else {
                        console.log(`ℹ️ [IMAP ${usuario.configCorreo.emailOperativo}]: Correo ignorado (sin palabras clave): "${asunto}"`);
                    }
                }
            } catch (err) {
                console.error(`❌ [IMAP ${usuario.configCorreo.emailOperativo}]: Error leyendo mensaje:`, err.message);
            }

        };

        try {
            await client.connect();
            console.log(`✅ [IMAP MULTIUSUARIO]: Escuchando ${usuario.configCorreo.emailOperativo} en ${hostLimpio} (Usuario: ${uid})`);

            // 2. Obtenemos el lock SIN liberarlo hasta que se cierre la conexión
            const lock = await client.getMailboxLock('INBOX');

            // Revisar si ya había algún correo sin leer antes de conectar
            await revisarBandeja();

            // 3. Escuchar nuevos correos mientras el lock permanece activo en IDLE
            client.on('exists', async () => {
                console.log(`🔔 [IMAP ${usuario.configCorreo.emailOperativo}]: Nuevo correo detectado en INBOX...`);
                await revisarBandeja();
            });

            client.on('close', () => {
                try { lock.release(); } catch (e) { }
                if (!estadoUsuario.activo) return;
                console.warn(`⚠️ [IMAP ${usuario.configCorreo.emailOperativo}]: Conexión cerrada. Reconectando en 30s...`);
                estadoUsuario.timerReconexion = setTimeout(conectarYEscuchar, 30000);
            });

        } catch (err) {
            console.error(`❌ [IMAP ${usuario.configCorreo.emailOperativo}]: Falló conexión:`, err.message);
            try { await client.logout(); } catch (e) { }
            if (estadoUsuario.activo) {
                estadoUsuario.timerReconexion = setTimeout(conectarYEscuchar, 30000);
            }
        }
    };


    conectarYEscuchar();
};

// Se llama al arrancar app.js: levanta todos los usuarios activos en BD
const inicializarLectorCorreos = async (io) => {
    ioInstance = io;
    try {
        const usuariosActivos = await Usuario.find({ 'configCorreo.activo': true });
        console.log(`📬 [IMAP MULTIUSUARIO]: Iniciando ${usuariosActivos.length} buzones configurados...`);
        for (const usuario of usuariosActivos) {
            iniciarLectorUsuario(usuario);
        }
    } catch (error) {
        console.error('❌ [IMAP MULTIUSUARIO ERROR]: No se pudieron cargar los usuarios:', error.message);
    }
};

// Añadir al final de correoEntrante.js
const sincronizarCorreoUsuarioAhora = async (usuarioId) => {
    const uid = usuarioId.toString();
    const usuario = await Usuario.findById(uid);

    // 1. Ignorar remitentes automáticos, newsletters y alertas de empleo
    const remitentesIgnorados = [
        'noreply', 'no-reply', 'donotreply', 'mailer-daemon',
        'linkedin.com', 'facebookmail.com', 'instagram.com',
        'tiktok.com', 'google.com', 'mercadolibre.com', 'newsletter'
    ];

    if (remitentesIgnorados.some(bloqueado => remitenteEmail.includes(bloqueado))) {
        console.log(`🚫 [IMAP]: Correo automático ignorado de ${remitenteEmail}`);
        return;
    }

    // 2. Evitar falsos positivos como "Solicitud sencilla" de LinkedIn
    const textoLimpioParaFiltro = textoCompleto.replace(/solicitud sencilla/g, '');


    if (!usuario?.configCorreo?.activo || !usuario?.configCorreo?.emailOperativo || !usuario?.configCorreo?.appPassword) {
        return { ok: false, msg: 'Correo operativo no configurado o inactivo.' };
    }

    let hostLimpio = (usuario.configCorreo.hostImap || 'imap.gmail.com')
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .trim();
    if (!hostLimpio || hostLimpio === 'gmail.com') hostLimpio = 'imap.gmail.com';

    const passwordPlana = desencriptar(usuario.configCorreo.appPassword);



    const client = new ImapFlow({
        host: hostLimpio,
        port: usuario.configCorreo.puertoImap || 993,
        secure: true,
        auth: {
            user: usuario.configCorreo.emailOperativo,
            pass: passwordPlana
        },
        logger: false
    });

    let procesados = 0;

    try {
        await client.connect();
        const lock = await client.getMailboxLock('INBOX');

        try {
            // Buscar correos no leídos
            const listaMensajes = await client.search({ seen: false });
            const recientes = (listaMensajes || []).slice(-10); // Máximo 10 por barrido

            for (const seqId of recientes) {
                const correoCrudo = await client.fetchOne(seqId, { source: true });
                const correoParseado = await simpleParser(correoCrudo.source);

                const asunto = correoParseado.subject || '';
                const cuerpoTexto = correoParseado.text || '';
                const textoCompleto = `${asunto} ${cuerpoTexto}`.toLowerCase();

                const palabrasClave = [
                    'cotizacion', 'cotización', 'cotizaciones', 'cotizar', 'cotízame', 'cotizame', 'cotizo',
                    'presupuesto', 'presupuestos', 'presupuestar', 'presupuestame',
                    'solicitud', 'solicitudes', 'solicitar', 'requerimiento', 'requiero', 'comprar'
                ];

                if (palabrasClave.some(palabra => textoLimpioParaFiltro.includes(palabra))) {
                    const payloadInicial = {
                        usuarioId: uid,
                        nombreCliente: correoParseado.from.value[0]?.name || 'Cliente por Correo',
                        telefono: undefined,
                        correo: correoParseado.from.value[0]?.address,
                        mensajeOriginal: cuerpoTexto || asunto,
                        canalEntrada: 'correo',
                        tituloAsunto: asunto || 'Solicitud de Presupuesto',
                        fechaOriginal: correoParseado.date || new Date()
                    };

                    await procesarSolicitudEntrante(payloadInicial, ioInstance);
                    await client.messageFlagsAdd(seqId, ['\\Seen']);
                    procesados++;
                }
            }
        } finally {
            lock.release();
        }

        await client.logout();
        return { ok: true, procesados, msg: `Sincronización completada (${procesados} nuevas solicitudes).` };

    } catch (error) {
        console.error(`❌ [SYNC MANUAL IMAP (${uid})]:`, error.message);
        try { await client.logout(); } catch (e) { }
        return { ok: false, msg: error.message };
    }
};


module.exports = {
    inicializarLectorCorreos,
    iniciarLectorUsuario,
    detenerLectorUsuario,
    sincronizarCorreoUsuarioAhora

};
