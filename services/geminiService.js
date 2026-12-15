const { GoogleGenerativeAI } = require('@google/generative-ai');

const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

/**
 * Analiza el texto de un correo o WhatsApp para extraer información estructurada del cliente y su solicitud.
 * Incluye rotación automática de modelos si alguno presenta alta demanda (503) o límite de cuota (429).
 */
const analizarMensajeCotizacion = async (textoMensaje) => {
    const modelosDisponibles = ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'];

    const promptSistema = `
        Actúa como un agente experto en operaciones de sistemas CRM y procesamiento analítico de datos comerciales.
        Tu tarea consiste en extraer de forma quirúrgica la información de una solicitud entrante para estructurarla en un formato JSON limpio.

        INSTRUCCIONES CRÍTICAS DE EXTRACCIÓN:
        1. NOMBRE DEL REMITENTE: Busca en el cuerpo o rigurosamente en la firma corporativa (debajo de '--'). Extrae el nombre real completo (Ej: "Malcolm Córdova"). Ignora títulos como Ing., Lic., Dr., etc.
        2. EMPRESA: Identifica la organización (Ej: "Klyntic"). Si es un correo personal o no hay rastro institucional, coloca "Particular".
        3. CANALES DE CONTACTO: Extrae el correo electrónico de contacto institucional que figure en la firma. Busca y extrae los números telefónicos/móviles completos incluyendo su código de área o prefijo internacional (Ej: "+58 412-952.88.00"). Si hay varios, sepáralos por comas.
        4. LISTADO DE PRODUCTOS: Mapea línea por línea cada artículo solicitado con su cantidad numérica exacta y su descripción técnica con variables (modelos, procesadores, gamas). Si no se especifica cantidad, asume 1.

        MENSAJE ENTRANTE DEL CLIENTE PARA ANALIZAR:
        """
        ${textoMensaje}
        """
    `;

    const generationConfig = {
        responseMimeType: 'application/json',
        responseSchema: {
            type: 'OBJECT',
            properties: {
                nombreExtraido: { type: 'STRING', description: 'Nombre completo y real del remitente.' },
                empresa: { type: 'STRING', description: 'Nombre comercial de la empresa o "Particular".' },
                correoContacto: { type: 'STRING', description: 'Email institucional extraído de la firma del remitente.' },
                telefonos: { type: 'STRING', description: 'Teléfono o teléfonos corporativos con formato internacional si aplica.' },
                productosLista: {
                    type: 'ARRAY',
                    description: 'Colección indexada de cada uno de los productos o servicios solicitados.',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            cantidad: { type: 'NUMBER', description: 'Cantidad física solicitada.' },
                            productoDetalle: { type: 'STRING', description: 'Descripción detallada con variaciones de modelo o capacidad.' }
                        },
                        required: ['cantidad', 'productoDetalle']
                    }
                }
            },
            required: ['nombreExtraido', 'empresa', 'correoContacto', 'telefonos', 'productosLista'],
        },
    };

    for (const nombreModelo of modelosDisponibles) {
        try {
            const modelo = ai.getGenerativeModel(
                { model: nombreModelo },
                { apiVersion: 'v1beta' }
            );

            const resultado = await modelo.generateContent({
                contents: [{ role: 'user', parts: [{ text: promptSistema }] }],
                generationConfig
            });

            const respuestaJson = JSON.parse(resultado.response.text());
            console.log(`🧠 [GEMINI PARSER (${nombreModelo})]: Respuesta estructurada obtenida con éxito:`, respuestaJson);
            return respuestaJson;

        } catch (error) {
            console.warn(`⚠️ [GEMINI PARSER]: Modelo '${nombreModelo}' no disponible (${error.status || error.message}). Probando siguiente respaldo...`);
        }
    }

    console.error('❌ [GEMINI SERVICE ERROR]: Todos los modelos fallaron temporalmente.');
    return {
        nombreExtraido: 'Cliente Nuevo',
        empresa: 'Particular',
        correoContacto: '',
        telefonos: '',
        productosLista: [{ cantidad: 1, productoDetalle: 'Producto por analizar' }]
    };
};

module.exports = { analizarMensajeCotizacion };
