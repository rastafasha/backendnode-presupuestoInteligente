const Cliente = require('../models/Cliente');

/**
 * 🟢 CREAR NUEVO CLIENTE (MANUAL DESDE FRONTEND)
 * POST: /api/clientes
 */

const crearCliente = async (req, res) => {
    try {
        const { nombre, empresa, telefono, correo } = req.body;
        // Toma el usuarioId del token (req.uid) o del body si lo envía un proceso interno
        const usuarioId = req.uid || req.body.usuarioId;

        if (!usuarioId) {
            return res.status(400).json({ ok: false, msg: 'El usuarioId es obligatorio para vincular el cliente.' });
        }

        // Construimos las condiciones de búsqueda solo con los campos que realmente traigan valor
        const condicionesDuplicado = [];
        if (telefono) condicionesDuplicado.push({ telefono });
        if (correo) condicionesDuplicado.push({ correo });

        if (condicionesDuplicado.length > 0) {
            const existeCliente = await Cliente.findOne({
                usuarioId, // 🌟 Solo valida duplicados dentro de la cartera de este usuario
                $or: condicionesDuplicado
            });

            if (existeCliente) {
                return res.status(400).json({
                    ok: false,
                    msg: 'Ya existe un cliente registrado en tu cartera con ese teléfono o correo.'
                });
            }
        }

        const nuevoCliente = new Cliente({
            usuarioId,
            nombre,
            empresa,
            telefono,
            correo
        });
        await nuevoCliente.save();

        // 🔥 Emitir únicamente a la sala privada del usuario dueño del cliente
        if (req.io) {
            req.io.to(usuarioId.toString()).emit('crm-cliente-creado', nuevoCliente);
        }

        return res.status(201).json({
            ok: true,
            msg: 'Cliente creado exitosamente en el CRM.',
            cliente: nuevoCliente
        });
    } catch (error) {
        console.error('❌ [CRUD CLIENTE ERROR]:', error.message);
        return res.status(500).json({ ok: false, msg: 'Error interno al crear el cliente.' });
    }
};


/**
 * 🔵 OBTENER TODOS LOS CLIENTES (CON PAGINACIÓN OPCIONAL)
 * GET: /api/clientes
 */
const obtenerClientes = async (req, res) => {
    try {
        // Si es SUPERADMIN o ADMIN ve todos; si es usuario normal, solo los suyos
        const filtro = (req.role === 'SUPERADMIN' || req.role === 'ADMIN') 
            ? {} 
            : { usuarioId: req.uid };

        const clientes = await Cliente.find(filtro).sort({ fechaRegistro: -1 });
        
        return res.status(200).json({
            ok: true,
            total: clientes.length,
            clientes
        });
    } catch (error) {
        console.error('❌ [CRUD CLIENTE ERROR]:', error.message);
        return res.status(500).json({ ok: false, msg: 'Error interno al obtener los clientes.' });
    }
};

/**
 * 🔍 OBTENER UN CLIENTE POR ID
 * GET: /api/clientes/:id
 */
const obtenerClientePorId = async (req, res) => {
    try {
        const filtro = (req.role === 'SUPERADMIN' || req.role === 'ADMIN')
            ? { _id: req.params.id }
            : { _id: req.params.id, usuarioId: req.uid };

        const cliente = await Cliente.findOne(filtro);
        if (!cliente) {
            return res.status(404).json({ ok: false, msg: 'Cliente no encontrado o sin permisos para verlo.' });
        }

        return res.status(200).json({ ok: true, cliente });
    } catch (error) {
        console.error('❌ [CRUD CLIENTE ERROR]:', error.message);
        return res.status(500).json({ ok: false, msg: 'ID de cliente no válido o error de consulta.' });
    }
};


/**
 * 🟠 ACTUALIZAR CLIENTE
 * PUT: /api/clientes/:id
 */
const actualizarCliente = async (req, res) => {
    try {
        const { nombre, empresa, telefono, correo } = req.body;
        const clienteId = req.params.id;
        const esAdmin = req.role === 'SUPERADMIN' || req.role === 'ADMIN';

        // 1. Verificar que el cliente exista y pertenezca al usuario
        const filtroBusqueda = esAdmin ? { _id: clienteId } : { _id: clienteId, usuarioId: req.uid };
        const clienteExistente = await Cliente.findOne(filtroBusqueda);

        if (!clienteExistente) {
            return res.status(404).json({
                ok: false,
                msg: 'El cliente que intenta actualizar no existe o no tienes permisos.'
            });
        }

        // 2. Validar si los nuevos datos chocan con otro cliente DEL MISMO USUARIO
        const condicionesConflicto = [];
        if (telefono) condicionesConflicto.push({ telefono });
        if (correo) condicionesConflicto.push({ correo });

        if (condicionesConflicto.length > 0) {
            const conflictoContacto = await Cliente.findOne({
                usuarioId: clienteExistente.usuarioId,
                _id: { $ne: clienteId },
                $or: condicionesConflicto
            });

            if (conflictoContacto) {
                return res.status(400).json({
                    ok: false,
                    msg: 'El número de teléfono o correo ya pertenecen a otro cliente de tu cartera.'
                });
            }
        }

        // 3. Actualizar
        const clienteActualizado = await Cliente.findByIdAndUpdate(
            clienteId,
            { nombre, empresa, telefono, correo },
            { new: true, runValidators: true }
        );

        // 🔥 Emitir solo a la sala privada del usuario dueño del cliente
        if (req.io && clienteActualizado.usuarioId) {
            req.io.to(clienteActualizado.usuarioId.toString()).emit('crm-cliente-actualizado', clienteActualizado);
        }

        return res.status(200).json({
            ok: true,
            msg: 'Ficha de cliente actualizada correctamente.',
            cliente: clienteActualizado
        });
    } catch (error) {
        console.error('❌ [CRUD CLIENTE ERROR]:', error.message);
        return res.status(500).json({ ok: false, msg: 'Error interno al actualizar el cliente.' });
    }
};


/**
 * 🔴 ELIMINAR CLIENTE
 * DELETE: /api/clientes/:id
 */
const eliminarCliente = async (req, res) => {
    try {
        const esAdmin = req.role === 'SUPERADMIN' || req.role === 'ADMIN' || req.role === 'PARTNER';
        
        // Filtramos por _id y usuarioId para evitar que un usuario borre clientes de otro
        const filtro = esAdmin 
            ? { _id: req.params.id } 
            : { _id: req.params.id, usuarioId: req.uid };

        const clienteEliminado = await Cliente.findOneAndDelete(filtro);
        
        if (!clienteEliminado) {
            return res.status(404).json({ 
                ok: false, 
                msg: 'El cliente que intenta eliminar no existe o no tienes permisos.' 
            });
        }

        // 🔥 Notificar únicamente a la sala privada del usuario dueño del cliente
        if (req.io && clienteEliminado.usuarioId) {
            req.io.to(clienteEliminado.usuarioId.toString()).emit('crm-cliente-eliminado', { id: req.params.id });
        }

        return res.status(200).json({
            ok: true,
            msg: `El cliente "${clienteEliminado.nombre}" ha sido removido del sistema.`
        });
    } catch (error) {
        console.error('❌ [CRUD CLIENTE ERROR]:', error.message);
        return res.status(500).json({ ok: false, msg: 'Error interno al eliminar el cliente.' });
    }
};

module.exports = {
    crearCliente,
    obtenerClientes,
    obtenerClientePorId,
    actualizarCliente,
    eliminarCliente
};
