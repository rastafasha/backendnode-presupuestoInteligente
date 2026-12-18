const mongoose = require('mongoose');

// NUEVO: Sub-esquema para almacenar de forma exacta el desglose de productos que la IA extrae
const ArticuloSolicitadoSchema = new mongoose.Schema({
    cantidad: { type: Number, default: 1 },
    productoDetalle: { type: String, required: true },
    imagenUrl: { type: String, default: '' } // 👈 Opcional: por si guardas foto directa por artículo
});

const ProveedorSchema = new mongoose.Schema({
    nombreProveedor: { type: String, required: true },
    precioCosto: { type: Number, required: true },
    urlOrigen: { type: String },
    imagenUrl: { type: String, default: '' },       // 👈 IMPRESCINDIBLE: evita que Mongoose la borre
    productoAsociado: { type: String, default: '' }, // 👈 IMPRESCINDIBLE: conserva el vínculo con el artículo
    contactoProveedor: { type: String }
});

// Sub-esquema opcional para las detecciones de Roboflow
const DeteccionVisionSchema = new mongoose.Schema({
    etiqueta: { type: String },     // Ej: 'laptop'
    confianza: { type: Number },    // Ej: 89.5
    coordenadas: {
        x: Number,
        y: Number,
        width: Number,
        height: Number
    }
}, { _id: false });

const CotizacionSchema = new mongoose.Schema({
    clienteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cliente', required: true },
    usuarioId: { type: mongoose.Schema.Types.ObjectId, ref: 'Usuario', required: true },


    // Mantiene el string resumido compacto (ej: "1x Mac book, 1x iPhone...") para títulos rápidos en tablas
    productoSolicitado: { type: String, required: true }, 
    
    // 🔥 NUEVO CAMPO: Colección exacta para renderizar en el Paso 2 de tu modal en Angular
    articulosDetallados: [ArticuloSolicitadoSchema], 
    // 🔥 NUEVOS CAMPOS DE METADATOS:
    tituloAsunto: { type: String, default: 'Solicitud Comercial' }, // Almacena el Subject del correo
    fechaRecepcionOriginal: { type: Date, default: Date.now },       // Almacena la fecha exacta del email

    
    canalEntrada: { type: String, enum: ['whatsapp', 'correo'], required: true },
    
    // Lista de proveedores encontrados por la IA/Scraper
    proveedoresEncontrados: [ProveedorSchema],
    
    // Datos finales que llenará el usuario desde Angular
    porcentajeGanancia: { type: Number, default: 0 },
    precioFinalVenta: { type: Number, default: 0 },
    proveedorSeleccionadoId: { type: mongoose.Schema.Types.ObjectId }, 

    // NUEVOS CAMPOS OPCIONALES PARA VISIÓN ARTIFICIAL
    imagenAdjuntaUrl: { type: String, default: null },
    deteccionesVision: [DeteccionVisionSchema],
    
    estado: { 
        type: String, 
        enum: ['pendiente_analisis', 'listo_para_enviar', 'enviado'], 
        default: 'pendiente_analisis' 
    },
    fechaSolicitud: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Cotizacion', CotizacionSchema);
