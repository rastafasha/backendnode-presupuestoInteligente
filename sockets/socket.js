// sockets/socket.js
const { iniciarSesionUsuario, getWhatsappClient } = require('../config/whatsapp');

module.exports = function(io) {

    io.on('connection', function(socket) {
        console.log('🔌 [WEBSOCKET]: Un panel de Angular se ha conectado con éxito.');

        // 🌟 1. SALA PRIVADA POR USUARIO (Aísla QR, notificaciones y cotizaciones)
        socket.on('unirse-sala-usuario', function(usuarioId) {
            if (!usuarioId) return;
            const sala = usuarioId.toString();
            socket.join(sala);
            console.log(`👤 [WEBSOCKET]: Usuario [${sala}] unido a su sala privada.`);
        });

        // =========================================================================
        // 💬 CONTROL DE FLUJO DE WHATSAPP MULTIUSUARIO
        // =========================================================================
        
        // Iniciar vinculación de WhatsApp cuando el usuario presiona "Conectar" en Angular
        socket.on('iniciar-whatsapp-usuario', function(usuarioId) {
            if (!usuarioId) return;
            iniciarSesionUsuario(usuarioId.toString());
        });

        // Consultar el estado actual del cliente WhatsApp de ese usuario específico
        socket.on('solicitar-estado-whatsapp', function(usuarioId) {
            if (!usuarioId) return;
            const uid = usuarioId.toString();
            const client = getWhatsappClient(uid);

            if (!client) {
                socket.emit('whatsapp-status', { estado: 'desconectado' });
                return;
            }

            if (client.pupPage && !client.pupPage.isClosed()) {
                if (client.info && client.info.wid) {
                    socket.emit('whatsapp-status', { estado: 'conectado' });
                } else {
                    socket.emit('whatsapp-status', { estado: 'esperando_qr' });
                }
            } else {
                socket.emit('whatsapp-status', { estado: 'cargando' });
            }
        });

        // =========================================================================
        // 📋 EVENTOS RECIBIDOS DESDE EL FRONTEND
        // =========================================================================

        socket.on('marcar-cotizacion-en-revision', function(data) {
            // Si viene usuarioId, solo avisa a los pestañas abiertas de ese mismo equipo/usuario
            if (data?.usuarioId) {
                socket.to(data.usuarioId.toString()).emit('bloquear-fila-revision', data);
            } else {
                socket.broadcast.emit('bloquear-fila-revision', data);
            }
        });

        socket.on('log-operaciones', function(msg) {
            console.log('🛠️ [LOG FRONTEND]: ' + msg);
        });

        socket.on('disconnect', function() {
            console.log('❌ [WEBSOCKET]: Panel de Angular desconectado.');
        });
    });
};
