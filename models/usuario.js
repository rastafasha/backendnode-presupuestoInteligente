'use strict'
var mongoose = require('mongoose');
const { Schema, model } = require('mongoose');

const usuarioSchema = Schema({
    username: { type: String, require: true },
    email: { type: String, require: true, unique: true },
    password: { type: String, require: true },
    role: { type: String, require: true, default: 'USER' },
    terminos: { type: Boolean, require: false },
    google: { type: Boolean, default: false },
    profile: { type: Schema.Types.ObjectId, ref: 'Profile' },
    project: { type: Schema.Types.ObjectId, ref: 'Project' },
    

    // Nueva configuración para IMAP y Nodemailer por usuario
    configCorreo: {
        activo: { type: Boolean, default: false },
        emailOperativo: { type: String, trim: true, lowercase: true },
        appPassword: { type: String }, // Contraseña de aplicación encriptada
        hostImap: { type: String, default: 'https://gmail.com' },
        puertoImap: { type: Number, default: 993 },
        palabrasClave: { type: [String], default: ['presupuesto', 'cotizacion'] }
    },
    createdAt: { type: Date, default: Date.now, required: true },
    updatedAt: { type: Date, default: Date.now, required: true },

}, { collection: 'usuarios' });

// En el método toJSON, oculta también la contraseña de aplicación para no enviarla al frontend
usuarioSchema.method('toJSON', function() {
    const { __v, _id, password, ...object } = this.toObject();
    if (object.configCorreo) {
        delete object.configCorreo.appPassword;
    }
    object.uid = _id;
    return object;
});

module.exports = mongoose.model('Usuario', usuarioSchema);