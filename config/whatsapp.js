const { Client, LocalAuth, RemoteAuth, MessageMedia } = require('whatsapp-web.js');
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
            } catch (error) { }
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
            try { await client.destroy(); } catch (e) { }
            clientesWhatsapp.delete(uid);
        });

        // Oyente de mensajes entrantes vinculado al usuario dueño de este WhatsApp
        client.on('message', async (msg) => {
            // Ignorar mensajes de grupos o estados
            if (msg.from.includes('@g.us') || msg.from === 'status@broadcast') return;

            const textoMensaje = (msg.body || '').toLowerCase();
            const palabrasClave = [
                'cotizacion', 'cotización', 'presupuesto', 'solicitud', 'cotizar', 'cotizame', 'precio'
            ];

            if (palabrasClave.some(palabra => textoMensaje.includes(palabra))) {
                try {
                    const contacto = await msg.getContact();

                    // 1. Jerarquía segura para obtener el nombre real de WhatsApp
                    const candidatosNombre = [
                        contacto.name,          // Nombre guardado en la agenda del teléfono
                        contacto.pushname,      // Nombre público de perfil de WhatsApp
                        contacto.verifiedName,  // Nombre verificado de WhatsApp Business
                        msg._data?.notifyName   // Metadato crudo del paquete entrante
                    ];

                    // Filtramos valores vacíos o que sean solo el número de teléfono
                    const nombreValido = candidatosNombre.find(
                        n => n && n.trim() !== '' && !/^\+?\d[\d\s-]+$/.test(n.trim())
                    );

                    const nombreCliente = nombreValido ? nombreValido.trim() : 'Cliente por WhatsApp';

                    // 2. Obtener el número real (evitando IDs @lid si contacto.number está disponible)
                    const numeroCrudo = contacto.number || msg.from.replace(/@(c\.us|lid)/g, '');
                    const telefonoLimpio = numeroCrudo.replace(/\D/g, '');


                    let imagenBase64Entrante = null;
                    if (msg.hasMedia) {
                        try {
                            const media = await msg.downloadMedia();
                            if (media && media.mimetype && media.mimetype.startsWith('image/')) {
                                imagenBase64Entrante = media.data; // Base64 puro listo para Roboflow
                            }
                        } catch (mediaErr) {
                            console.warn(`⚠️ [WHATSAPP (${uid})]: No se pudo descargar imagen entrante:`, mediaErr.message);
                        }
                    }

                    const payloadInicial = {
                        usuarioId: uid,
                        nombreCliente,
                        telefono: telefonoLimpio ? `+${telefonoLimpio}` : undefined,
                        mensajeOriginal: msg.body,
                        imagenBase64: imagenBase64Entrante,
                        canalEntrada: 'whatsapp',
                        // Dejamos tituloAsunto vacío o dinámico para que cotizacionController use el nombre de Gemini
                        tituloAsunto: nombreValido ? `WhatsApp - ${nombreCliente}` : '',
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
const enviarMensajeWhatsApp = async (usuarioId, numero, mensaje, imagenUrl = null) => {
    try {
        const uid = usuarioId.toString();
        const client = clientesWhatsapp.get(uid);

        if (!client || !client.info || !client.info.wid) {
            console.error(`❌ [WHATSAPP ERROR]: El cliente del usuario '${uid}' no está listo o falta escanear QR.`);
            return false;
        }

        const whatsappJID = numero.includes('@c.us') ? numero : `${numero}@c.us`;

        // Si viene una URL de imagen válida, intentamos enviarla con el presupuesto como caption
        if (imagenUrl && typeof imagenUrl === 'string' && imagenUrl.startsWith('http')) {
            try {
                const media = await MessageMedia.fromUrl(imagenUrl, { unsafeMime: true });
                await client.sendMessage(whatsappJID, media, { caption: mensaje });
                console.log(`✅ [WHATSAPP CON IMAGEN (${uid})]: Propuesta visual enviada a [${whatsappJID}].`);
                return true;
            } catch (mediaError) {
                console.warn(`⚠️ [WHATSAPP MEDIA (${uid})]: No se pudo cargar la imagen, enviando solo texto:`, mediaError.message);
                // Continúa automáticamente al envío normal de texto
            }
        }

        await client.sendMessage(whatsappJID, mensaje);

        console.log(`✅ [WHATSAPP (${uid})]: Mensaje enviado a [${whatsappJID}].`);
        return true;
    } catch (error) {
        console.error(`❌ [CRÍTICO ENVIAR WHATSAPP]:`, error.message);
        return false;
    }
};

const sincronizarWhatsappUsuarioAhora = async (usuarioId) => {
    const uid = usuarioId.toString();
    const client = clientesWhatsapp.get(uid);

    if (!client || !client.info || !client.info.wid) {
        // Si no estaba levantado, lo inicializamos
        await iniciarSesionUsuario(uid);
        return { ok: false, msg: 'Iniciando sesión de WhatsApp. Intenta sincronizar en unos segundos.' };
    }

    let procesados = 0;
    const chats = await client.getChats();
    const chatsNoLeidos = chats.filter(c => c.unreadCount > 0 && !c.isGroup);

    for (const chat of chatsNoLeidos) {
        const mensajes = await chat.fetchMessages({ limit: chat.unreadCount });
        for (const msg of mensajes) {
            if (msg.fromMe) continue;
            const texto = (msg.body || '').toLowerCase();
            const palabrasClave = ['cotizacion', 'cotización', 'presupuesto', 'solicitud', 'cotizar', 'cotizame', 'precio'];

            if (palabrasClave.some(p => texto.includes(p))) {
                const contacto = await msg.getContact();
                const nombreCliente = contacto.name || contacto.pushname || contacto.verifiedName || 'Cliente por WhatsApp';
                const numeroLimpio = (contacto.number || msg.from.replace(/@(c\.us|lid)/g, '')).replace(/\D/g, '');

                await procesarSolicitudEntrante({
                    usuarioId: uid,
                    nombreCliente,
                    telefono: numeroLimpio ? `+${numeroLimpio}` : undefined,
                    mensajeOriginal: msg.body,
                    canalEntrada: 'whatsapp',
                    tituloAsunto: `WhatsApp - ${nombreCliente}`,
                    fechaOriginal: new Date(msg.timestamp * 1000)
                }, ioInstance);

                procesados++;
            }
        }
        await chat.sendSeen(); // Marcar chat como leído para no reprocesarlo
    }

    return { ok: true, procesados };
};


module.exports = {
    setIoWhatsapp,
    iniciarSesionUsuario,
    enviarMensajeWhatsApp,
    sincronizarWhatsappUsuarioAhora,
    getWhatsappClient: (usuarioId) => clientesWhatsapp.get(usuarioId?.toString())
};
