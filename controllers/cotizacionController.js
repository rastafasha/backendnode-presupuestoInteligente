const Cotizacion = require('../models/Cotizacion');
const Cliente = require('../models/Cliente');
const Notificacion = require('../models/Notificacion'); // Importar el nuevo esquema
const { enviarNotificacionPushGlobal } = require('../routes/notipushRoutes');
const { analizarMensajeCotizacion } = require('../services/geminiService');
const { enviarCorreoPropuesta } = require('../services/mailService'); // Trae tu Nodemailer
const { buscarProveedoresWeb } = require('../services/scraperService'); // 🌟 Importamos tu servicio de búsqueda
const { detectarArticulosConRoboflow } = require('../services/roboflowService');



// Enviar la propuesta manual con ganancia calculada (Soporta individual y lote consolidado)

const enviarPropuestaManual = async (req, res) => {
    const {
        cotizacionId,
        canalEnvio,
        correoDestino,
        // 🌟 Capturamos el nuevo array estructurado con los checkboxes de Angular
        ofertasElegidas,
        // Mantener propiedades sueltas por si usas algún botón individual antiguo
        porcentajeGanancia,
        precioCostoSeleccionado,
        nombreProveedorSeleccionado
    } = req.body;

    try {
        // 1. Validar que la cotización exista y traer los datos del cliente
        const cotizacion = await Cotizacion.findById(cotizacionId).populate('clienteId');
        if (!cotizacion) {
            return res.status(404).json({ ok: false, msg: 'La cotización solicitada no existe.' });
        }

         // 1. PREPARACIÓN GENERAL DE IMÁGENES 
        const imagenesParaEnvio = [
            cotizacion.imagenAdjuntaUrl,
            ...(cotizacion.proveedoresEncontrados || [])
                .filter(p => p.imagenUrl)
                .map(p => p.imagenUrl)
        ].filter((url, index, self) => url && self.indexOf(url) === index).slice(0, 3);

        const cliente = cotizacion.clienteId;
        let precioFinalVentaAcumulado = 0;
        let margenHistoricoGuardar = 0;

        // 🔀 DETERMINAR EL FORMATO DE ENTRADA: EMPAQUETAR A ARRAYS
        let listaAProcesar = [];
        if (ofertasElegidas && ofertasElegidas.length > 0) {
            listaAProcesar = ofertasElegidas;
            // Para el histórico guardamos el promedio de ganancia del lote o el del primer ítem
            margenHistoricoGuardar = parseFloat(ofertasElegidas[0].gananciaAplicada) || 0;
        } else {
            // Fallback: Si se usó el formato viejo individual, lo convertimos a estructura de array
            const costoSuero = parseFloat(precioCostoSeleccionado) || 0;
            const margenSuelto = parseFloat(porcentajeGanancia) || 0;
            margenHistoricoGuardar = margenSuelto;

            listaAProcesar = [{
                articulo: cotizacion.productoSolicitado,
                proveedor: nombreProveedorSeleccionado || 'Proveedor Web',
                precioVenta: costoSuero * (1 + (margenSuelto / 100))
            }];
        }

        // 📝 CONSTRUIR EL DESGLOSE LÍNEA POR LÍNEA Y CALCULAR EL TOTAL GENERAL SUMADO
        let lineasProductosText = '';
        listaAProcesar.forEach((item) => {
            const precioVentaItem = parseFloat(item.precioVenta) || 0;
            precioFinalVentaAcumulado += precioVentaItem;

            // Formato limpio con viñetas para el cuerpo del mensaje
            lineasProductosText += `• *${item.articulo}* -> *$${precioVentaItem.toFixed(2)}*\n`;
        });

        // --- CANAL DE ENVÍO: WHATSAPP  ---
        if (canalEnvio === 'whatsapp') {
            const { enviarMensajeWhatsApp } = require('../config/whatsapp');
            if (!cliente.telefono) {
                return res.status(400).json({ ok: false, msg: 'Este cliente no posee un número de teléfono registrado.' });
            }

            const numeroLimpio = cliente.telefono.replace(/\D/g, '');
            const plantillaWhatsapp =
                `¡Hola, *${cliente.nombre}*! 👋🌟\n\n` +
                `Te saludamos de tu plataforma comercial. Con gusto te compartimos el presupuesto formal adaptado para tu solicitud:\n\n` +
                `${lineasProductosText}\n` +
                `📊 *PRECIO TOTAL NETO:* *$${precioFinalVentaAcumulado.toFixed(2)}*\n\n` +
                `Quedamos totalmente atentos a tus comentarios para procesar tu orden de inmediato. ¡Que tengas un excelente día! 🚀`;

            const idInstanciaSegura = cotizacion.usuarioId || req.uid;
            const imagenPrincipalWhatsapp = imagenesParaEnvio[0] || null;

            const despachoExitoso = await enviarMensajeWhatsApp(
                idInstanciaSegura,
                numeroLimpio,
                plantillaWhatsapp,
                imagenPrincipalWhatsapp
            );

            if (!despachoExitoso) {
                return res.status(500).json({
                    ok: false,
                    msg: 'La pasarela automatizada se está inicializando o requiere escaneo QR en el panel.'
                });
            }

            console.log(`💬 [WHATSAPP MANUAL BLINDADO]: Propuesta enviada con éxito a ${cliente.telefono}`);
        }


        // --- CANAL DE ENVÍO: CORREO (GMAIL) ---
                // --- CANAL DE ENVÍO: CORREO (GMAIL) ---
        else if (canalEnvio === 'correo') {
            const emailFinal = (correoDestino || cliente.correo || '').trim();

            if (!emailFinal) {
                return res.status(400).json({ ok: false, msg: 'Este cliente no posee un correo electrónico registrado.' });
            }

            // Si el cliente no tenía correo en su ficha CRM, lo guardamos automáticamente
            if (!cliente.correo && emailFinal) {
                cliente.correo = emailFinal;
                await cliente.save();
            }

            // Limpiamos los asteriscos de formato de WhatsApp para que el cuerpo del email sea plano y elegante
            const textoLimpioEmail = lineasProductosText.replace(/\*/g, '');

            

            await enviarCorreoPropuesta(
                cotizacion.usuarioId || req.uid,
                emailFinal,
                cliente.nombre,
                textoLimpioEmail,
                precioFinalVentaAcumulado,
                imagenesParaEnvio
            );
            console.log(`📧 [GMAIL CONSOLIDADO]: Propuesta enviada con éxito a ${emailFinal}`);
        }


        else {
            return res.status(400).json({ ok: false, msg: 'Canal de envío no válido configurado.' });
        }

        // 3. 🌟 PERSISTENCIA SEGURA EN MONGO: Guardamos números limpios y reales (Evitamos NaN)
        cotizacion.porcentajeGanancia = margenHistoricoGuardar;
        cotizacion.precioFinalVenta = precioFinalVentaAcumulado; // Guarda la sumatoria total del lote
        cotizacion.estado = 'enviado';
        await cotizacion.save();

        // 4. Notificar a Angular por WebSockets para congelar o pintar las filas de la UI
        req.io.emit('cotizacion-enviada-exito', {
            cotizacionId: cotizacion._id,
            estado: cotizacion.estado,
            precioFinalVenta: cotizacion.precioFinalVenta
        });

        return res.status(200).json({
            ok: true,
            msg: `Presupuesto consolidado enviado y registrado con éxito por ${canalEnvio}.`,
            precioFinalVenta: precioFinalVentaAcumulado
        });

    } catch (error) {
        console.error('❌ [ERROR ENVIAR PROPUESTA]:', error.message);
        return res.status(500).json({
            ok: false,
            msg: 'Error crítico interno al procesar el envío de la propuesta.',
            error: error.message
        });
    }
};

const solicitudesEnProceso = new Set();
// Procesar el mensaje entrante (Llamado por los eventos reactivos de GMAIL IMAP o WhatsApp)
const procesarSolicitudEntrante = async (payload, io) => {
    // Recibimos los metadatos puros consolidados desde los oyentes
    const { usuarioId, nombreCliente, telefono, correo, mensajeOriginal, 
        canalEntrada, tituloAsunto, fechaOriginal, imagenUrl,      // 👈 Nuevo (opcional)
        imagenBase64  } = payload;

    try {
        const claveUnica = `${usuarioId}_${canalEntrada}_${(mensajeOriginal || '').trim().substring(0, 60)}`;
        if (solicitudesEnProceso.has(claveUnica)) {
            console.log('⏭️ [ANTI-DUPLICADO]: Solicitud ya en proceso, ignorando evento repetido.');
            return;
        }
        solicitudesEnProceso.add(claveUnica);
        setTimeout(() => solicitudesEnProceso.delete(claveUnica), 15000); // Libera tras 15s
        
        let textoEnriquecido = mensajeOriginal || '';
        let deteccionesGuardadas = []; // 👈 DECLARA ESTA VARIABLE AQUÍ

        // =========================================================================
        // 👁️ VISIÓN POR COMPUTADORA (ROBOFLOW)
        // =========================================================================
        if (imagenUrl || imagenBase64) {
            try {
                console.log('👁️ [ROBOFLOW]: Analizando imagen adjunta del cliente...');
                const inputImagen = imagenUrl || imagenBase64;
                const esUrl = Boolean(imagenUrl);

                const resultadoVision = await detectarArticulosConRoboflow(inputImagen, esUrl, 0.60);

                if (resultadoVision.ok && resultadoVision.totalDetectados > 0) {
                    deteccionesGuardadas = resultadoVision.detecciones; // 👈 ASÍGNALA AQUÍ

                    const resumenVisual = deteccionesGuardadas
                        .map(d => `${d.etiqueta} (confianza: ${d.confianza}%)`)
                        .join(', ');

                    console.log(`✅ [ROBOFLOW]: Objetos detectados -> ${resumenVisual}`);
                    textoEnriquecido += `\n[DETECCIÓN VISUAL EN IMAGEN ADJUNTA]: El sistema de visión artificial identificó: ${resumenVisual}.`;
                }
            } catch (visionError) {
                console.warn('⚠️ [ROBOFLOW WARNING]: Continuando solo con texto:', visionError.message);
            }
        }
        // =========================================================================

         console.log('🧠 [IA]: Enviando mensaje a Gemini para extracción estructurada...');
        const analisisIA = await analizarMensajeCotizacion(mensajeOriginal);

        // 🌟 FILTRO DE NOMBRES GENÉRICOS (Evita que "Cliente Nuevo" pise el pushname de WhatsApp)
        const nombresGenericos = [
            'cliente nuevo', 
            'cliente whatsapp', 
            'cliente por whatsapp', 
            'cliente por correo', 
            'sin nombre'
        ];

        const iaTieneNombreReal = analisisIA.nombreExtraido &&
            !nombresGenericos.includes(analisisIA.nombreExtraido.toLowerCase().trim()) &&
            !/^\+?\d[\d\s-]+$/.test(analisisIA.nombreExtraido.trim());

        const nombreFinal = iaTieneNombreReal
            ? analisisIA.nombreExtraido.trim()
            : nombreCliente;

        // =========================================================================
        // 🇻🇪 TRATAMIENTO QUIRÚRGICO DE TELÉFONO INMUNE A CAÍDAS Y ERRORES
        // =========================================================================
        let telefonoFinal = telefono;

        // Validamos de forma segura si Gemini extrajo algún número válido del cuerpo del texto
        if (analisisIA.telefonos && typeof analisisIA.telefonos === 'string' && analisisIA.telefonos.trim() !== '') {
            const arrayTelefonos = analisisIA.telefonos.split(',');
            if (arrayTelefonos.length > 0 && arrayTelefonos[0].trim() !== '') {
                telefonoFinal = arrayTelefonos[0].trim();
            }
        }

        // 🌟 CORRECCIÓN CRÍTICA DE ANCLAJE: Declaramos correoFinal e impedimos el ReferenceError
        const correoFinal = correo || analisisIA.correoContacto || undefined;
        let telefonoNormalizado = undefined;

        if (telefonoFinal) {
            // Dejamos únicamente los dígitos numéricos puros eliminando letras como "@lid"
            const digitos = telefonoFinal.replace(/\D/g, ''); 
            
            if (digitos.length > 0) {
                // 🚀 PARCHE MAESTRO DEFINITIVO (Detecta prefijos corruptos como 1204 o 6835)
                if ((digitos.includes('1204') || digitos.includes('6835')) && digitos.length > 11) {
                    console.log('⚠️ [CRM]: Detectado ID técnico de red de Venezuela. Reconstruyendo número móvil...');
                    
                    // Extraemos de forma quirúrgica los últimos 6 dígitos correspondientes al final del teléfono real
                    const colaNumeroLocal = digitos.slice(-6); // Ej: Extrae "113408" de forma exacta
                    
                    // Inyectamos el prefijo de país (58), el código de área móvil (414) y el dígito inicial común (0)
                    // Consiguiendo armar: 58 + 414 + 0 + 113408
                    telefonoNormalizado = `+584140${colaNumeroLocal}`; 
                } 
                // Si el número ya viene con estructura móvil normal de Venezuela sin código de país
                else if (/^(414|424|412|416|426)/.test(digitos)) {
                    telefonoNormalizado = `+58${digitos}`;
                } 
                // Caso por defecto para cualquier otro formato o país
                else {
                    telefonoNormalizado = `+${digitos}`;
                }
            }
        }
        console.log(`✅ [CRM MATRICULA]: Guardando de forma exitosa en MongoDB el teléfono: ${telefonoNormalizado}`);
        // =========================================================================

        // 1. CRM: Buscar o crear cliente actualizando su ficha comercial con datos finos de la IA
        let cliente = null;
        // 1. Buscar el cliente dentro de la cartera de ESTE usuario
        if (telefonoNormalizado) {
            cliente = await Cliente.findOne({ usuarioId, telefono: telefonoNormalizado });
        } else if (correoFinal) {
            cliente = await Cliente.findOne({ usuarioId, correo: correoFinal });
        }

        // 2. Si no existe, crearlo incluyendo usuarioId
        if (!cliente) {
            cliente = new Cliente({
                usuarioId,
                nombre: nombreFinal,
                telefono: telefonoNormalizado, // Guarda el número estandarizado limpio
                correo: correoFinal,
                empresa: analisisIA.empresa || 'Particular'
            });
            await cliente.save();
            console.log(`👤 [CRM EXITO]: Nuevo cliente registrado: ${nombreFinal}`);
        } else {
            let requiereActualizacion = false;

            // 🌟 ACTUALIZAR NOMBRE SI ERA GENÉRICO O SI GEMINI EXTRAJO UNO REAL
            const nombresGenericos = ['cliente nuevo', 'cliente whatsapp', 'cliente por correo', 'sin nombre'];
            const nombreActualEsGenerico = !cliente.nombre ||
                nombresGenericos.includes(cliente.nombre.toLowerCase().trim()) ||
                /^\+?\d+$/.test(cliente.nombre.trim()); // Si el nombre guardado era solo un número

            const nuevoNombreValido = nombreFinal &&
                !nombresGenericos.includes(nombreFinal.toLowerCase().trim()) &&
                !/^\+?\d+$/.test(nombreFinal.trim());

            if (nombreActualEsGenerico && nuevoNombreValido && cliente.nombre !== nombreFinal) {
                cliente.nombre = nombreFinal;
                requiereActualizacion = true;
            }

            if (!cliente.telefono && telefonoNormalizado) { cliente.telefono = telefonoNormalizado; requiereActualizacion = true; }
            if (!cliente.correo && correoFinal) { cliente.correo = correoFinal; requiereActualizacion = true; }
            if ((!cliente.empresa || cliente.empresa === 'Particular') && analisisIA.empresa && analisisIA.empresa !== 'Particular') {
                cliente.empresa = analisisIA.empresa;
                requiereActualizacion = true;
            }
            if (requiereActualizacion) {
                await cliente.save();
                console.log(`🔄 [CRM ACTUALIZACION]: Ficha de cliente actualizada: ${cliente.nombre}`);
            }
        }

        // 2. SCRAPER: Búsqueda de proveedores en bloque optimizada para cuota gratuita (Free Tier)
        let todosLosProveedores = [];
        let imagenFinalCotizacion = imagenUrl || null; // 👈 Declarada fuera del if para poder usarla abajo

        if (analisisIA.productosLista && analisisIA.productosLista.length > 0) {
            todosLosProveedores = await buscarProveedoresWeb(analisisIA.productosLista);

            // Si el cliente no envió foto, tomamos la primera imagen referencial válida del scraper
            if (!imagenFinalCotizacion) {
                imagenFinalCotizacion = todosLosProveedores.find(p => p.imagenUrl)?.imagenUrl || null;
            }
        }

        let articulosConImagen = [];

        if (analisisIA.productosLista && analisisIA.productosLista.length > 0) {
            todosLosProveedores = await buscarProveedoresWeb(analisisIA.productosLista);

            // Vinculamos cada artículo detallado con la imagen encontrada en proveedores
            articulosConImagen = analisisIA.productosLista.map(art => {
                const nombreArt = (art.productoDetalle || '').toLowerCase().trim();
                const matchProv = todosLosProveedores.find(p => {
                    const prodProv = (p.productoAsociado || '').toLowerCase().trim();
                    return p.imagenUrl && (prodProv === nombreArt || prodProv.includes(nombreArt) || nombreArt.includes(prodProv));
                });

                return {
                    ...art,
                    imagenUrl: matchProv?.imagenUrl || imagenUrl || ''
                };
            });

            if (!imagenFinalCotizacion) {
                imagenFinalCotizacion = articulosConImagen.find(a => a.imagenUrl)?.imagenUrl || null;
            }
        }

        


        // 🌟 CANDADO ANTI-VALIDATION ERROR: Construimos el string y forzamos un Fallback si viene vacío
        let resumenProductos = '';
        if (analisisIA.productosLista && analisisIA.productosLista.length > 0) {
            resumenProductos = analisisIA.productosLista
                .map(p => `${p.cantidad}x ${p.productoDetalle}`)
                .join(', ');
        }

        // Si por algún motivo la cadena quedó vacía, le inyectamos un texto válido para cumplir con Mongoose
        if (!resumenProductos || resumenProductos.trim() === '') {
            resumenProductos = `Solicitud de Equipos de Tecnología (${canalEntrada})`;
        }

        const asuntoFinal = tituloAsunto && tituloAsunto.trim() !== ''
            ? tituloAsunto
            : `Solicitud ${canalEntrada === 'whatsapp' ? 'WhatsApp' : 'Correo'} - ${nombreFinal}`;
        

        // 3. PERSISTENCIA EN MONGO: Guardamos la cotización de forma segura
        const nuevaCotizacion = new Cotizacion({
            usuarioId, 
            clienteId: cliente._id,
            tituloAsunto: asuntoFinal,
            fechaRecepcionOriginal: fechaOriginal || new Date(),
            productoSolicitado: resumenProductos,
            articulosDetallados: articulosConImagen.length > 0
                ? articulosConImagen
                : [{ cantidad: 1, productoDetalle: mensajeOriginal.substring(0, 50), imagenUrl: imagenUrl || '' }],
            proveedoresEncontrados: todosLosProveedores,
            canalEntrada: canalEntrada,
            imagenAdjuntaUrl: imagenFinalCotizacion,
            deteccionesVision: deteccionesGuardadas || [],
            estado: todosLosProveedores.length > 0 ? 'listo_para_enviar' : 'pendiente_analisis'
        });
        await nuevaCotizacion.save();

        // Alerta histórica para la campana de notificaciones de Angular
        const alertaHistorica = new Notificacion({
            usuarioId, 
            titulo: `📦 ${nuevaCotizacion.tituloAsunto}`,
            mensaje: `${cliente.nombre} solicitó: ${resumenProductos}`,
            tipo: 'ANALISIS_COMPLETADO',
            referenciaCotizacionId: nuevaCotizacion._id
        });
        await alertaHistorica.save();

        // 4. TRANSMISIÓN WEBSOCKET: Empaquetamos la carga para inyectar directo al modal de Angular
        const dataParaFrontend = {
            cotizacionId: nuevaCotizacion._id,
            cliente: {
                id: cliente._id,
                nombre: cliente.nombre,
                empresa: cliente.empresa,
                telefono: cliente.telefono,
                correo: cliente.correo
            },
            tituloAsunto: nuevaCotizacion.tituloAsunto,
            fechaRecepcionOriginal: nuevaCotizacion.fechaRecepcionOriginal,
            productoSolicitado: nuevaCotizacion.productoSolicitado,
            articulosDetallados: nuevaCotizacion.articulosDetallados,
            proveedoresEncontrados: nuevaCotizacion.proveedoresEncontrados,
            mensajeOriginal,
            canalEntrada,
            imagenAdjuntaUrl: imagenFinalCotizacion,
            deteccionesVision: deteccionesGuardadas || [],
            estado: nuevaCotizacion.estado,
            fecha: nuevaCotizacion.fechaSolicitud
        };

        // Emitimos los eventos asíncronos en tiempo real por los sockets unificados
        if (usuarioId) {
            io.to(usuarioId.toString()).emit('nueva-solicitud-entrante', dataParaFrontend);
            io.to(usuarioId.toString()).emit('nueva-notificacion-campana', alertaHistorica);
        }

        // 5. NOTIFICACIÓN PUSH WEB: Despachamos la alerta nativa al navegador del SuperAdmin
        const tituloNoti = `📦 Nueva Cotización Lista`;
        const cuerpoNoti = `${cliente.nombre} (${canalEntrada}) solicitó: ${resumenProductos}`;
        const rutaDestinoAngular = `/dashboard/clients?cotId=${nuevaCotizacion._id}`;

        await enviarNotificacionPushGlobal(tituloNoti, cuerpoNoti, rutaDestinoAngular);
        console.log(`🚀 [WEBPUSH]: Alerta comercial despachada con éxito hacia: ${rutaDestinoAngular}`);

        return dataParaFrontend;

    } catch (error) {
        console.error("❌ [CONTROLADOR]: Error crítico al procesar solicitud entrante:");
        console.error(error.stack || error.message || error);
    }
};



const obtenerHistorialCotizaciones = async (req, res) => {
    try {
        // Buscamos todas las cotizaciones y ordenamos por las más recientes primero
        // .populate('clienteId') extrae de forma automática los datos de la ficha CRM asociada
        const cotizaciones = await Cotizacion.find()
            .populate('clienteId')
            .sort({ fechaSolicitud: -1 });

        return res.status(200).json({
            ok: true,
            total: cotizaciones.length,
            cotizaciones
        });
    } catch (error) {
        console.error('❌ [HISTORIAL COTIZACIONES ERROR]:', error.message);
        return res.status(500).json({
            ok: false,
            msg: 'Error interno en el servidor al intentar recuperar el historial de presupuestos.'
        });
    }
};

const obtenerCotizacionesPorCliente = async (req, res) => {
    try {
        const { clienteId } = req.params;
        const esAdmin = req.role === 'SUPERADMIN' || req.role === 'ADMIN';

        // Filtramos por clienteId y por el usuario dueño (salvo admins)
        const filtro = esAdmin
            ? { clienteId }
            : { clienteId, usuarioId: req.uid };

        const cotizaciones = await Cotizacion.find(filtro)
            .populate('clienteId')
            .sort({ fechaSolicitud: -1 });

        return res.status(200).json({
            ok: true,
            total: cotizaciones.length,
            cotizaciones
        });
    } catch (error) {
        console.error('❌ [COTIZACIONES CLIENTE ERROR]:', error.message);
        return res.status(500).json({
            ok: false,
            msg: 'Error interno al recuperar las cotizaciones del cliente.'
        });
    }
};



const obtenerClientePorCotizacion = async (req, res) => {
    try {
        const { cotId } = req.params;

        // Buscamos la cotización y extraemos el cliente populado de forma automática
        const cotizacion = await Cotizacion.findById(cotId).populate('clienteId');

        if (!cotizacion) {
            return res.status(404).json({ ok: false, msg: 'La cotización solicitada no existe.' });
        }

        return res.status(200).json({
            ok: true,
            cliente: cotizacion.clienteId // Retorna la ficha completa del CRM lista para el modal
        });
    } catch (error) {
        console.error('❌ [BUSCAR POR COTIZACION ERROR]:', error.message);
        return res.status(500).json({
            ok: false,
            msg: 'Error interno en el servidor al buscar el cliente.'
        });
    }
};

module.exports = {
    procesarSolicitudEntrante,
    enviarPropuestaManual,
    obtenerHistorialCotizaciones,
    obtenerCotizacionesPorCliente,
    obtenerClientePorCotizacion
};
