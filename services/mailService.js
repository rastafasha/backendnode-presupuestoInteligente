const nodemailer = require('nodemailer');
const Usuario = require('../models/usuario');
const { desencriptar } = require('../helpers/cryptoHelper');

/**
 * Despacha un correo formal al cliente usando la cuenta operativa del usuario dueño de la cotización.
 * @param {string} usuarioId - ID del usuario en MongoDB.
 * @param {string} destino - Correo electrónico del cliente.
 * @param {string} nombreCliente - Nombre del destinatario.
 * @param {string} producto - Desglose de productos cotizados.
 * @param {number} precioFinal - Precio calculado con el margen de ganancia.
 * @param {string|Array<string>} imagenes - (Opcional) URL única o array de URLs de imágenes de los artículos.
 */
const enviarCorreoPropuesta = async (usuarioId, destino, nombreCliente, producto, precioFinal, imagenes = []) => {
    try {
        // 1. Buscar la configuración de correo operativo del usuario
        const usuario = await Usuario.findById(usuarioId);
        if (!usuario?.configCorreo?.emailOperativo || !usuario?.configCorreo?.appPassword) {
            throw new Error('El usuario no tiene configurado un correo operativo o contraseña de aplicación.');
        }

        const emailRemitente = usuario.configCorreo.emailOperativo;
        const passwordPlana = desencriptar(usuario.configCorreo.appPassword);

        // 2. Instanciar el transporter dinámicamente para este usuario
        const transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: emailRemitente,
                pass: passwordPlana
            }
        });

        // Formatear saltos de línea del desglose para que se vean limpios en la tabla HTML
        const productoHtml = producto.replace(/\n/g, '<br>');

        // 3. Normalizar imágenes (acepta un string único o un array de URLs válidas)
        const listaImagenes = (Array.isArray(imagenes) ? imagenes : [imagenes])
            .filter(url => typeof url === 'string' && url.startsWith('http'));

        // Construir galería HTML solo si hay imágenes válidas
        const bloqueImagenesHtml = listaImagenes.length > 0
            ? `
              <div style="margin: 20px 0; padding: 14px; background-color: #ffffff; border: 1px solid #e0e0e0; border-radius: 6px; text-align: center;">
                  <p style="margin: 0 0 10px 0; font-size: 12px; font-weight: bold; color: #666; text-transform: uppercase; letter-spacing: 0.5px;">
                      ${listaImagenes.length > 1 ? 'Imágenes Referenciales de los Artículos' : 'Imagen Referencial del Artículo'}
                  </p>
                  <div style="text-align: center;">
                      ${listaImagenes.map(url => `
                          <img src="${url}" 
                               alt="Producto cotizado" 
                               style="max-width: 160px; max-height: 140px; width: auto; height: auto; border-radius: 4px; border: 1px solid #eee; margin: 4px; display: inline-block; vertical-align: middle;" />
                      `).join('')}
                  </div>
              </div>
            `
            : '';

        const opcionesCorreo = {
            from: `"${usuario.username || 'Departamento Comercial'}" <${emailRemitente}>`,
            to: destino,
            subject: `📌 Presupuesto Oficial: ${nombreCliente}`,
            html: `
                <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 10px rgba(0,0,0,0.05);">
                    <div style="background-color: #1a73e8; color: white; padding: 24px; text-align: center;">
                        <h2 style="margin: 0; font-size: 24px;">Propuesta Comercial</h2>
                    </div>
                    <div style="padding: 24px; color: #333; line-height: 1.6;">
                        <p style="font-size: 16px;">¡Hola, <strong>${nombreCliente}</strong>!</p>
                        <p>Atendiendo a tu amable solicitud, te presentamos la cotización formal detallada para tu requerimiento:</p>
                        
                        <div style="background-color: #f8f9fa; border-left: 4px solid #1a73e8; padding: 16px; margin: 20px 0; border-radius: 4px;">
                            <table style="width: 100%; border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 6px 0; color: #666; vertical-align: top;"><strong>Concepto / Detalle:</strong></td>
                                    <td style="padding: 6px 0; text-align: right;">${productoHtml}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #666;"><strong>Precio Final (Neto):</strong></td>
                                    <td style="padding: 6px 0; text-align: right; color: #1a73e8; font-size: 18px;"><strong>$${precioFinal.toFixed(2)}</strong></td>
                                </tr>
                            </table>
                        </div>

                        ${bloqueImagenesHtml}
                        
                        <p style="font-size: 14px; color: #666;">* Los precios publicados incluyen los costos logísticos operativos del mercado actual.</p>
                        <hr style="border: 0; border-top: 1px solid #eaeaea; margin: 24px 0;">
                        <p style="margin-bottom: 0;">Quedamos totalmente a tu disposición para formalizar la orden o aclarar cualquier duda técnica.</p>
                        <p style="margin-top: 5px;">Saludos cordiales,</p>
                        <p style="color: #1a73e8; font-weight: bold; margin: 0;">${usuario.username || 'Presupuesto Inteligente App'}</p>
                    </div>
                </div>
            `
        };

        const info = await transporter.sendMail(opcionesCorreo);
        console.log(`📧 [NODEMAILER (${emailRemitente})]: Correo enviado con éxito a [${destino}]. ID: ${info.messageId}`);
        return true;
    } catch (error) {
        console.error('❌ [NODEMAILER ERROR]: Error despachando correo:', error.message);
        throw error;
    }
};

module.exports = { enviarCorreoPropuesta };
