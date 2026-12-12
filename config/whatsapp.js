const { Client, LocalAuth, RemoteAuth } = require('whatsapp-web.js');
const { MongoStore } = require('wwebjs-mongo');
const { procesarSolicitudEntrante } = require('../controllers/cotizacionController');
const mongoose = require('mongoose');
const fs = require('fs');

// 🌟 Mapa de clientes activos por usuario: Map<usuarioId, Client>
const clientesWhatsapp = new Map();
let ioInstance;

// 1. Configurar el listener global de Sockets (se llama una sola vez en app.js)
const setIoWhatsapp = (io) => {
    ioInstance = io;
};

// 2. Levantar una instancia de WhatsApp exclusiva para un usuario
const iniciarSesionUsuario = async (usuarioId) => {
    const uid = usuarioId.toString();

    // Evitar duplicar si ya está inicializado o conectado
    if (clientesWhatsapp.has(uid)) {
        const existente = clientesWhatsapp.get(uid);
        if (existente.info && existente.info.wid) {
            ioInstance?.to(uid).emit('whatsapp-status', { estado: 'conectado' });
            return;
        }
    }

    console.log(`🔄 [WHATSAPP (${uid})]: Inicializando pasarela para el usuario...`);
    ioInstance?.to(uid).emit('whatsapp-status', { estado: 'cargando' });

    try {
        const isProduction = process.env.NODE_ENV === 'production';
        const clientIdUnico = `presupuesto-user-${uid}`;
        let estrategiaAutenticacion;

        if (isProduction) {
            const store = new MongoStore({ mongoose: mongoose });
            estrategiaAutenticacion = new RemoteAuth({
                store: store,
                backupSyncIntervalMs: 300000,
                clientId: clientIdUnico,
                dataPath: '/tmp'
            });
        } else {
            estrategiaAutenticacion = new LocalAuth({
                clientId: clientIdUnico,
                dataPath: './whatsapp_auth_session'
            });
        }

        const client = new Client({
            authTimeoutMs: 300000,
            qrMaxImages: 10,
            takeoverOnConflict: true,
            takeoverTimeoutMs: 30000,
            authStrategy: estrategiaAutenticacion,
            puppeteer: {
                headless: true,
                defaultViewport: { width: 1024, height: 768 },
                executablePath: isProduction
                    ? '/opt/render/project/src/.cache/puppeteer/chrome/linux-151.0.7922.71/chrome-linux64/chrome'
                    : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-gpu',
                    '--no-first-run',
                    '--no-zygote',
                    '--disable-extensions',
                    '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                    '--disable-backgrounding-occluded-windows',
                    '--disable-background-timer-throttling',
                    '--disable-renderer-backgrounding',
                    '--disable-background-networking',
                    '--disable-software-rasterizer',
                    '--process-per-tab',
                    '--force-device-scale-factor=1',
                    '--disable-component-update',
                    '--disable-features=IsolateOrigins,site-per-process',
                    '--ignore-certificate-errors',
                    isProduction ? '--js-flags=--max-old-space-size=256' : '--js-flags=--max-old-space-size=4096',
                    ...(isProduction ? ['--single-process'] : [])
                ]
            }
        });

        clientesWhatsapp.set(uid, client);

        // Interceptor para ahorrar ancho de banda
        client.on('pup_page_created', async (page) => {
            try {
                await page.setRequestInterception(true);
                page.on('request', (request) => {
                    if (['image', 'font', 'media'].includes(request.resourceType())) {
                        request.abort();
                    } else {
                        request.continue();
                    }
                });
            } catch (error) {}
        });

        // Eventos emitidos SOLO a la sala privada del usuario (ioInstance.to(uid))
        client.on('qr', (qr) => {
            console.log(`📌 [WHATSAPP (${uid})]: Nuevo QR generado.`);
            ioInstance?.to(uid).emit('whatsapp-qr', { qr });
            ioInstance?.to(uid).emit('whatsapp-status', { estado: 'esperando_qr' });
        });

        client.on('authenticated', () => {
            console.log(`✅ [WHATSAPP (${uid})]: Sesión autenticada.`);
            ioInstance?.to(uid).emit('whatsapp-status', { estado: 'autenticado' });
        });

        client.on('ready', () => {
            console.log(`🚀 [WHATSAPP (${uid})]: ¡Cliente listo!`);
            ioInstance?.to(uid).emit('whatsapp-status', { estado: 'conectado' });
        });

        client.on('auth_failure', (msg) => {
            console.error(`❌ [WHATSAPP (${uid})]: Fallo autenticación:`, msg);
            ioInstance?.to(uid).emit('whatsapp-status', { estado: 'error_autenticacion', detalle: msg });
        });

        client.on('disconnected', async (reason) => {
            console.warn(`⚠️ [WHATSAPP (${uid})]: Desconectado:`, reason);
            ioInstance?.to(uid).emit('whatsapp-status', { estado: 'desconectado', detalle: reason });
            try { await client.destroy(); } catch (e) {}
            clientesWhatsapp.delete(uid);
        });

        // Oyente de mensajes entrantes vinculado al usuario dueño de este WhatsApp
        client.on('message', async (msg) => {
            const textoMensaje = msg.body.toLowerCase();
            const palabrasClave = [
                'cotizacion', 'cotización', 'presupuesto', 'solicitud', 'cotizar', 'cotizame', 'precio'
            ];

            if (palabrasClave.some(palabra => textoMensaje.includes(palabra))) {
                try {
                    const contacto = await msg.getContact();
                    const nombreCliente = contacto.pushname || 'Cliente por WhatsApp';
                    const telefonoEnvioCrudo = msg.from.replace('@c.us', '');

                    const payloadInicial = {
                        usuarioId: uid, // 🌟 Vinculado directamente al dueño de este WhatsApp
                        nombreCliente,
                        telefono: `+${telefonoEnvioCrudo}`,
                        mensajeOriginal: msg.body,
                        canalEntrada: 'whatsapp',
                        tituloAsunto: `Mensaje de WhatsApp - ${nombreCliente}`,
                        fechaOriginal: new Date()
                    };

                    await procesarSolicitudEntrante(payloadInicial, ioInstance);
                } catch (err) {
                    console.error(`❌ [WHATSAPP (${uid}) ERROR]:`, err.message);
                }
            }
        });

        if (isProduction) {
            const nombreZipFantasma = `RemoteAuth-session-${clientIdUnico}.zip`;
            if (!fs.existsSync(nombreZipFantasma)) {
                fs.writeFileSync(nombreZipFantasma, '');
            }
        }

        client.initialize().catch(err => console.error(`❌ Error inicializando [${uid}]:`, err.message));

    } catch (error) {
        console.error(`❌ Error crítico WhatsApp [${uid}]:`, error.message);
    }
};

// 3. Enviar mensaje usando el cliente específico del usuario
const enviarMensajeWhatsApp = async (usuarioId, numero, mensaje) => {
    try {
        const uid = usuarioId.toString();
        const client = clientesWhatsapp.get(uid);

        if (!client || !client.info || !client.info.wid) {
            console.error(`❌ [WHATSAPP ERROR]: El cliente del usuario '${uid}' no está listo o falta escanear QR.`);
            return false;
        }

        const whatsappJID = numero.includes('@c.us') ? numero : `${numero}@c.us`;
        await client.sendMessage(whatsappJID, mensaje);

        console.log(`✅ [WHATSAPP (${uid})]: Mensaje enviado a [${whatsappJID}].`);
        return true;
    } catch (error) {
        console.error(`❌ [CRÍTICO ENVIAR WHATSAPP]:`, error.message);
        return false;
    }
};

module.exports = {
    setIoWhatsapp,
    iniciarSesionUsuario,
    enviarMensajeWhatsApp,
    getWhatsappClient: (usuarioId) => clientesWhatsapp.get(usuarioId?.toString())
};
