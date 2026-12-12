const { Schema, model } = require('mongoose');

const ClienteSchema = Schema({
    nombre: { type: String, required: true },
    usuarioId: { type: Schema.Types.ObjectId, ref: 'Usuario', required: true },
    empresa: { type: String, default: 'Particular' },
    telefono: { type: String },
    correo: { type: String },
    fechaRegistro: { type: Date, default: Date.now }
}, { collection: 'clientes' }); // 👈 Esto mantiene tu colección 'clientes' en MongoDB

ClienteSchema.index({ usuarioId: 1, telefono: 1 }, { unique: true, sparse: true });
ClienteSchema.index({ usuarioId: 1, correo: 1 }, { unique: true, sparse: true });

module.exports = model('Cliente', ClienteSchema); // 👈 Esto hace que ref: 'Cliente' funcione en populate()
