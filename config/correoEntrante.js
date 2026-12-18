const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const Usuario = require('../models/usuario');
const { desencriptar } = require('../helpers/cryptoHelper');
const { procesarSolicitudEntrante } = require('../controllers/cotizacionController');

let ioInstance;
// Mapa de conexiones activas: Map<usuarioIdString, { client, timerReconexion, activo }>
const clientesImapActivos = new Map();

/**
 * Extrae la primera imagen adjunta del correo parseado y la convierte a Base64 para Roboflow.
 */
const extraerImagenAdjuntaBase64 = (correoParseado) => {
    if (!correoParseado?.attachments || correoParseado.attachments.length === 0) {
        return null;
    }
    const adjuntoImagen = correoParseado.attachments.find(
        att => att.contentType && att.contentType.startsWith('image/') && att.content
    );
    return adjuntoImagen ? adjuntoImagen.content.toString('base64') : null;
};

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

        let hostLimpio = (usuario.configCorreo.hostImap || 'gmail.com')
            .replace(/^https?:\/\//i, '')
            .replace(/\/.*$/, '')
            .trim();

        if (!hostLimpio || hostLimpio === 'gmail.com') {
            hostLimpio = 'gmail.com';
        }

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

        estadoUsuario.client = client;

        client.on('error', (err) => {
            console.error(`⚠️ [IMAP ${usuario.configCorreo.emailOperativo}]: Parpadeo de red:`, err.message);
        });

        // Función auxiliar para procesar correos no leídos
        const revisarBandeja = async () => {
            try {
                let listaMensajes = await client.search({ seen: false });
                if (!listaMensajes || listaMensajes.length === 0) return;

                const recientes = listaMensajes.slice(-3);

                for (const seqId of recientes) {
                    let correoCrudo = await client.fetchOne(seqId, { source: true });
                    let correoParseado = await simpleParser(correoCrudo.source);

                    const remitenteEmail = (correoParseado.from?.value?.[0]?.address || '').toLowerCase();
                    const asunto = correoParseado.subject || '';
                    const cuerpoTexto = correoParseado.text || '';
                    const textoCompleto = `${asunto} ${cuerpoTexto}`.toLowerCase();

                    const remitentesIgnorados = [
                        'noreply', 'no-reply', 'donotreply', 'mailer-daemon',
                        'linkedin.com', 'facebookmail.com', 'instagram.com',
                        'tiktok.com', 'google.com', 'mercadolibre.com', 'newsletter', 'updates-noreply'
                    ];

                    if (remitentesIgnorados.some(bloqueado => remitenteEmail.includes(bloqueado))) {
                        console.log(`🚫 [IMAP]: Correo automático ignorado de ${remitenteEmail}`);
                        continue;
                    }

                    const textoLimpioParaFiltro = textoCompleto.replace(/solicitud sencilla/g, '');

                    const palabrasClave = [
                        'cotizacion', 'cotización', 'cotizaciones', 'cotizar', 'cotízame', 'cotizame', 'cotizo',
                        'presupuesto', 'presupuestos', 'presupuestar', 'presupuestame',
                        'solicitud', 'solicitudes', 'solicitar', 'requerimiento', 'requiero', 'comprar'
                    ];

                    if (palabrasClave.some(palabra => textoLimpioParaFiltro.includes(palabra))) {
                        console.log(`📩 [IMAP ${usuario.configCorreo.emailOperativo}]: Solicitud de ${correoParseado.from.text}`);

                        // 1. Marcar como leído ANTES de procesar para evitar duplicados
                        await client.messageFlagsAdd(seqId, ['\\Seen']);

                        // 2. Extraer imagen adjunta en Base64 para Roboflow
                        const imagenBase64Adjunta = extraerImagenAdjuntaBase64(correoParseado);
                        if (imagenBase64Adjunta) {
                            console.log(`🖼️ [IMAP]: Imagen adjunta detectada (${correoParseado.attachments[0]?.filename || 'imagen'}), enviando a Roboflow...`);
                        }

                        const payloadInicial = {
                            usuarioId: uid,
                            nombreCliente: correoParseado.from.value[0]?.name || 'Cliente por Correo',
                            telefono: undefined,
                            correo: correoParseado.from.value[0]?.address,
                            mensajeOriginal: cuerpoTexto || asunto,
                            imagenBase64: imagenBase64Adjunta,
                            canalEntrada: 'correo',
                            tituloAsunto: asunto || 'Solicitud de Presupuesto',
                            fechaOriginal: correoParseado.date || new Date()
                        };

                        await procesarSolicitudEntrante(payloadInicial, ioInstance);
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

            const lock = await client.getMailboxLock('INBOX');
            await revisarBandeja();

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

const sincronizarCorreoUsuarioAhora = async (usuarioId) => {
    const uid = usuarioId.toString();
    const usuario = await Usuario.findById(uid);

    if (!usuario?.configCorreo?.activo || !usuario?.configCorreo?.emailOperativo || !usuario?.configCorreo?.appPassword) {
        return { ok: false, msg: 'Correo operativo no configurado o inactivo.' };
    }

    let hostLimpio = (usuario.configCorreo.hostImap || 'gmail.com')
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .trim();
    if (!hostLimpio || hostLimpio === 'gmail.com') hostLimpio = 'gmail.com';

    const passwordPlana = desencriptar(usuario.configCorreo.appPassword);

    const client = new ImapFlow({
    host: hostLimpio,
    port: usuario.configCorreo.puertoImap || 993,
    secure: true,
    family: 4, // 👈 Fuerza IPv4 para evitar bloqueos de ruta IPv6
    connectionTimeout: 20000, // 👈 Amplía el tiempo de espera a 20 segundos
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
            const listaMensajes = await client.search({ seen: false });
            const recientes = (listaMensajes || []).slice(-10);

            for (const seqId of recientes) {
                const correoCrudo = await client.fetchOne(seqId, { source: true });
                const correoParseado = await simpleParser(correoCrudo.source);

                const remitenteEmail = (correoParseado.from?.value?.[0]?.address || '').toLowerCase();
                const asunto = correoParseado.subject || '';
                const cuerpoTexto = correoParseado.text || '';
                const textoCompleto = `${asunto} ${cuerpoTexto}`.toLowerCase();

                const remitentesIgnorados = [
                    'noreply', 'no-reply', 'donotreply', 'mailer-daemon',
                    'linkedin.com', 'facebookmail.com', 'instagram.com',
                    'tiktok.com', 'google.com', 'mercadolibre.com', 'newsletter'
                ];

                if (remitentesIgnorados.some(bloqueado => remitenteEmail.includes(bloqueado))) {
                    continue;
                }

                const textoLimpioParaFiltro = textoCompleto.replace(/solicitud sencilla/g, '');

                const palabrasClave = [
                    'cotizacion', 'cotización', 'cotizaciones', 'cotizar', 'cotízame', 'cotizame', 'cotizo',
                    'presupuesto', 'presupuestos', 'presupuestar', 'presupuestame',
                    'solicitud', 'solicitudes', 'solicitar', 'requerimiento', 'requiero', 'comprar'
                ];

                if (palabrasClave.some(palabra => textoLimpioParaFiltro.includes(palabra))) {
                    await client.messageFlagsAdd(seqId, ['\\Seen']);
                    const imagenBase64Adjunta = extraerImagenAdjuntaBase64(correoParseado);

                    const payloadInicial = {
                        usuarioId: uid,
                        nombreCliente: correoParseado.from.value[0]?.name || 'Cliente por Correo',
                        telefono: undefined,
                        correo: correoParseado.from.value[0]?.address,
                        mensajeOriginal: cuerpoTexto || asunto,
                        imagenBase64: imagenBase64Adjunta,
                        canalEntrada: 'correo',
                        tituloAsunto: asunto || 'Solicitud de Presupuesto',
                        fechaOriginal: correoParseado.date || new Date()
                    };

                    await procesarSolicitudEntrante(payloadInicial, ioInstance);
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
