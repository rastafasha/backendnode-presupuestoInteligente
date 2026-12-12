/*
    Ruta: /api/usuarios
*/
const { Router } = require('express');
const router = Router();
const { check } = require('express-validator');
const { validarCampos } = require('../middlewares/validar-campos');
const {
    getUsuariosList,
    crearUsuarios,
    actualizarUsuario,
    borrarUsuario,
    getUsuario,
    getAllUsers,
    actualizarUsuarioRole,
    actualizarConfigCorreo
} = require('../controllers/usuarioController');
const {
    validarJWT,
    validarAdminRole,
    validarAdminRoleOMismoUsuario,
    validarUserRole,
    validarSuperAdminRole,
    validarEditorRole,
    validarUserRoleOMismoUsuario
} = require('../middlewares/validar-jwt');

router.get('/',  getUsuariosList);
router.get('/all', validarJWT, getAllUsers);
router.get('/:id', [validarJWT], getUsuario);
router.delete('/delete/:id', [validarJWT], borrarUsuario);


router.post('/crear', [
    check('username', 'el username es obligatorio').not().isEmpty(),
    check('password', 'el password es obligatorio').not().isEmpty(),
    check('email', 'el email es obligatorio').isEmail(),
    validarCampos
], crearUsuarios);


router.put('/editar/:id', [
    validarJWT,
    // validarUserRoleOMismoUsuario,
    check('first_name', 'el nombre es obligatorio').not().isEmpty(),
    check('email', 'el email es obligatorio').isEmail(),
    check('role', 'el role es obligatorio').not().isEmpty(),
    validarCampos
], actualizarUsuario);

router.put('/config-correo', validarJWT, actualizarConfigCorreo);

router.put('/editarRole/:id', [
    validarJWT,
    // validarUserRoleOMismoUsuario,
    check('role', 'el role es obligatorio').not().isEmpty(),
    validarCampos
], actualizarUsuarioRole);







module.exports = router;