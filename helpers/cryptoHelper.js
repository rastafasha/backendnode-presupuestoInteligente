const crypto = require('crypto');

const ALGORITHM = 'aes-256-cbc';
const SECRET_KEY = crypto.scryptSync(process.env.JWT_SECRET, 'salt-presupuesto', 32);

const encriptar = (texto) => {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(ALGORITHM, SECRET_KEY, iv);
    const encriptado = Buffer.concat([cipher.update(texto, 'utf8'), cipher.final()]);
    return `${iv.toString('hex')}:${encriptado.toString('hex')}`;
};

const desencriptar = (hash) => {
    const [ivHex, contenidoHex] = hash.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const contenido = Buffer.from(contenidoHex, 'hex');
    const decipher = crypto.createDecipheriv(ALGORITHM, SECRET_KEY, iv);
    const desencriptado = Buffer.concat([decipher.update(contenido), decipher.final()]);
    return desencriptado.toString('utf8');
};

module.exports = { encriptar, desencriptar };
