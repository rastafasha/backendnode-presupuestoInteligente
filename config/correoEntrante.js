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
        try { await registro.client.logout(); } catch (e) {}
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

        const client = new ImapFlow({
            host: usuario.configCorreo.hostImap || 'https://gmail.com',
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

        try {
            await client.connect();
            console.log(`✅ [IMAP MULTIUSUARIO]: Escuchando ${usuario.configCorreo.emailOperativo} (Usuario: ${uid})`);

            let lock = await client.getMailboxLock('INBOX');
            try {
                client.on('exists', async () => {
                    let listaMensajes = await client.search({ seen: false });
                    if (listaMensajes.length === 0) return;

                    let ultimoId = listaMensajes[listaMensajes.length - 1];
                    let correoCrudo = await client.fetchOne(ultimoId, { source: true });
                    let correoParseado = await simpleParser(correoCrudo.source);

                    const asunto = correoParseado.subject || '';
                    const cuerpoTexto = correoParseado.text || '';
                    const textoCompleto = `${asunto} ${cuerpoTexto}`.toLowerCase();

                    const palabrasClave = [
                        'cotizacion', 'cotización', 'cotizaciones', 'cotizar', 'cotízame', 'cotizame', 'cotizo',
                        'presupuesto', 'presupuestos', 'presupuestar', 'presupuestame',
                        'solicitud', 'solicitudes', 'solicitar', 'requerimiento', 'requiero', 'comprar'
                    ];

                    if (palabrasClave.some(palabra => textoCompleto.includes(palabra))) {
                        console.log(`📩 [IMAP ${usuario.configCorreo.emailOperativo}]: Solicitud de ${correoParseado.from.text}`);

                        const payloadInicial = {
                            usuarioId: uid, // 🌟 Identificador del dueño de esta cuenta
                            nombreCliente: correoParseado.from.value[0]?.name || 'Cliente por Correo',
                            telefono: undefined,
                            correo: correoParseado.from.value[0]?.address,
                            mensajeOriginal: cuerpoTexto || asunto,
                            canalEntrada: 'correo',
                            tituloAsunto: asunto || 'Solicitud de Presupuesto',
                            fechaOriginal: correoParseado.date || new Date()
                        };

                        await procesarSolicitudEntrante(payloadInicial, ioInstance);
                        await client.messageFlagsAdd(ultimoId, ['\\Seen']);
                    }
                });
            } finally {
                if (lock) lock.release();
            }

            client.on('close', () => {
                if (!estadoUsuario.activo) return;
                console.warn(`⚠️ [IMAP ${usuario.configCorreo.emailOperativo}]: Conexión cerrada. Reconectando en 30s...`);
                estadoUsuario.timerReconexion = setTimeout(conectarYEscuchar, 30000);
            });

        } catch (err) {
            console.error(`❌ [IMAP ${usuario.configCorreo.emailOperativo}]: Falló conexión:`, err.message);
            try { await client.logout(); } catch (e) {}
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

module.exports = {
    inicializarLectorCorreos,
    iniciarLectorUsuario,
    detenerLectorUsuario
};
