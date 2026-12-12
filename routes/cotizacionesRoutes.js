/*
 Ruta: /api/cotizaciones
 */

const { Router } = require('express');
const router = Router();
const { enviarPropuestaManual, obtenerHistorialCotizaciones,
     obtenerCotizacionesPorCliente,
    obtenerClientePorCotizacion
 } = require('../controllers/cotizacionController');
 const { validarJWT } = require('../middlewares/validar-jwt');

router.get('/historial', validarJWT, obtenerHistorialCotizaciones);
router.get('/cliente/:clienteId', validarJWT, obtenerCotizacionesPorCliente);
router.get('/buscar-por-cotizacion/:cotId', validarJWT, obtenerClientePorCotizacion);
router.post('/enviar-propuesta', validarJWT, enviarPropuestaManual);


module.exports = router;