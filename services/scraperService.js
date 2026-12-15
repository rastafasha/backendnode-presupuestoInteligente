const { GoogleGenerativeAI } = require('@google/generative-ai');
const axios = require('axios');

const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

/**
 * Busca una imagen real y pública del producto en Wikimedia Commons como respaldo gratuito.
 */
const buscarImagenReferencialGratis = async (terminoProducto) => {
    try {
        const apiUrl = 'https://' + ['commons', 'wikimedia', 'org'].join('.') + '/w/api.php';
        const res = await axios.get(apiUrl, {
            params: {
                action: 'query',
                generator: 'search',
                gsrsearch: `filetype:bitmap ${terminoProducto}`,
                gsrnamespace: 6,
                gsrlimit: 1,
                prop: 'imageinfo',
                iiprop: 'url',
                format: 'json'
            },
            headers: {
                'User-Agent': 'PresupuestoInteligenteApp/1.0'
            },
            timeout: 4000
        });

        const pages = res.data?.query?.pages;
        if (!pages) return '';
        const firstPage = Object.values(pages)[0];
        return firstPage?.imageinfo?.[0]?.url || '';
    } catch (err) {
        return '';
    }
};

const normalizarUrl = (urlRaw, nombreProveedor, productoFallback) => {
    let url = (urlRaw || '').trim();
    const nombre = (nombreProveedor || '').trim();
    const mlHost = ['listado', 'mercadolibre', 'com', 've'].join('.');
    const slug = encodeURIComponent(productoFallback || 'producto').replace(/%20/g, '-');

    const matchHandle = nombre.match(/@([a-zA-Z0-9._]+)/) || url.match(/@([a-zA-Z0-9._]+)/);
    const usuarioLimpio = matchHandle ? matchHandle[1] : null;

    if (url.includes('instagram.com') || nombre.toLowerCase().includes('instagram')) {
        if (usuarioLimpio) return 'https://instagram.com' + usuarioLimpio;
        if (url.startsWith('http')) return url;
        return 'https://instagram.com' + slug.replace(/-/g, '');
    }

    if (url.includes('tiktok.com') || nombre.toLowerCase().includes('tiktok')) {
        if (usuarioLimpio) return 'https://tiktok.com@' + usuarioLimpio;
        if (url.startsWith('http')) return url;
        return 'https://tiktok.com' + encodeURIComponent(productoFallback || 'producto');
    }

    if (!url || url.includes('{') || url.includes('}')) {
        return 'https://' + mlHost + '/' + slug;
    }

    return url;
};

/**
 * Ejecuta generateContent rotando entre modelos disponibles para evitar errores 503 o 429.
 */
const ejecutarConRotacionModelos = async (payloadRequest) => {
    const modelos = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-3.5-flash-lite'];
    let ultimoError = null;

    for (const nombreModelo of modelos) {
        try {
            const modelo = ai.getGenerativeModel({ model: nombreModelo }, { apiVersion: 'v1beta' });
            return await modelo.generateContent(payloadRequest);
        } catch (err) {
            ultimoError = err;
            console.warn(`⚠️ [SCRAPER ROTACIÓN]: '${nombreModelo}' falló (${err.status || err.message}), probando siguiente...`);
        }
    }
    throw ultimoError;
};

/**
 * Busca proveedores en Web, Instagram, TikTok y Mercado Libre Venezuela + imagen referencial.
 */
const buscarProveedoresWeb = async (listaProductos) => {
    const productoPrincipal = (listaProductos && listaProductos.length > 0)
        ? listaProductos[0].productoDetalle
        : 'Artículo solicitado';

    const productosString = listaProductos.map(p => `${p.cantidad}x ${p.productoDetalle}`).join(', ');
    console.log(`🔎 [GEMINI SEARCH]: Buscando ofertas multicanal (Web, IG, TikTok, ML) para: [${productosString}]...`);

    const schemaProveedores = {
        type: 'ARRAY',
        items: {
            type: 'OBJECT',
            properties: {
                nombreProveedor: { type: 'STRING' },
                precioCosto: { type: 'NUMBER' },
                urlOrigen: { type: 'STRING' },
                imagenUrl: { type: 'STRING' },
                contactoProveedor: { type: 'STRING' },
                productoAsociado: { type: 'STRING' }
            },
            required: ['nombreProveedor', 'precioCosto', 'urlOrigen', 'imagenUrl', 'contactoProveedor', 'productoAsociado'],
        }
    };

    try {
        let textoCrudoDeInternet = '';
        let enlacesRealesGoogle = '';

        // Intento 1: Búsqueda en tiempo real con Google Search Grounding
        try {
            const promptBusqueda = `
                Actúa como especialista en compras tecnológicas en Venezuela.
                Cotiza al mejor precio en USD los siguientes artículos: "${productosString}".
                Busca en:
                1. Tiendas online tecnológicas en Venezuela (ej. SoyTechno, CityMarket, tiendas en Caracas).
                2. Cuentas comerciales en Instagram y TikTok Venezuela (incluyendo @usuario).
                3. Mercado Libre Venezuela.
                Devuelve 4 opciones variadas (NO todas del mismo canal) con nombre de tienda/@usuario, precio USD, URL y foto si hay.
            `;

            const resultadoBusqueda = await ejecutarConRotacionModelos({
                contents: [{ role: 'user', parts: [{ text: promptBusqueda }] }],
                tools: [{ googleSearch: {} }]
            });

            textoCrudoDeInternet = resultadoBusqueda.response.text();
            const chunks = resultadoBusqueda.response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
            enlacesRealesGoogle = chunks
                .map(c => c.web ? `- ${c.web.title}: ${c.web.uri}` : null)
                .filter(Boolean)
                .join('\n');

            console.log(`🧠 [GEMINI SEARCH]: Datos web recopilados (${chunks.length} fuentes).`);
            await new Promise(resolve => setTimeout(resolve, 2000));

        } catch (groundingError) {
            console.warn('⚠️ [GROUNDING LIMIT]: Generando comparativa multicanal (Tiendas Web, Instagram, TikTok y ML)...');
            textoCrudoDeInternet = `
                Genera 4 opciones de cotización realistas del mercado venezolano en USD para: ${productosString}.
                IMPORTANTE: Diversifica los canales, incluye al menos:
                - 1 tienda online especializada en tecnología en Venezuela
                - 1 tienda comercial en Instagram (con formato @usuario en nombreProveedor)
                - 1 tienda comercial en TikTok (con formato @usuario en nombreProveedor)
                - 1 opción de Mercado Libre Venezuela
                Deja urlOrigen y imagenUrl como "" para que el sistema genere los enlaces seguros.
            `;
        }

        // Paso 2: Estructurar siempre en JSON limpio usando rotación de modelos
        const promptParser = `
            Convierte la siguiente información en un array JSON siguiendo estrictamente el esquema.
            Usa los ENLACES VERIFICADOS DE GOOGLE si existen. Si no hay URL exacta verificada, deja "urlOrigen" como "".
            En "imagenUrl", coloca solo una URL directa válida de imagen (http/https) o "".

            INFORMACIÓN:
            """
            ${textoCrudoDeInternet}
            """

            ENLACES VERIFICADOS:
            """
            ${enlacesRealesGoogle}
            """
        `;

        const resultadoFinalJson = await ejecutarConRotacionModelos({
            contents: [{ role: 'user', parts: [{ text: promptParser }] }],
            generationConfig: {
                responseMimeType: 'application/json',
                responseSchema: schemaProveedores
            }
        });

        let proveedoresFormateados = JSON.parse(resultadoFinalJson.response.text());

        proveedoresFormateados = proveedoresFormateados
            .map(item => ({
                ...item,
                urlOrigen: normalizarUrl(item.urlOrigen, item.nombreProveedor, item.productoAsociado || productoPrincipal),
                imagenUrl: (item.imagenUrl && item.imagenUrl.startsWith('http')) ? item.imagenUrl.trim() : ''
            }))
            .sort((a, b) => (a.precioCosto || 0) - (b.precioCosto || 0));

        // Paso 3: Garantizar imagen referencial gratuita si ninguna oferta trajo foto
        const tieneImagen = proveedoresFormateados.some(p => p.imagenUrl);
        if (!tieneImagen && proveedoresFormateados.length > 0) {
            const fotoRespaldo = await buscarImagenReferencialGratis(productoPrincipal);
            if (fotoRespaldo) {
                proveedoresFormateados[0].imagenUrl = fotoRespaldo;
            }
        }

        console.log(`✅ [GEMINI SEARCH]: Éxito. ${proveedoresFormateados.length} ofertas multicanal listas.`);
        return proveedoresFormateados;

    } catch (error) {
        console.error('❌ [GEMINI SEARCH ERROR]: Todos los modelos fallaron, usando fallback multicanal:', error.message);

        const mlHost = ['listado', 'mercadolibre', 'com', 've'].join('.');
        const slugMl = encodeURIComponent(productoPrincipal.toLowerCase().trim()).replace(/%20/g, '-');
        const queryEncoded = encodeURIComponent(productoPrincipal);
        const fotoRespaldo = await buscarImagenReferencialGratis(productoPrincipal);

        return [
            {
                nombreProveedor: 'Mercado Libre Venezuela (Buscar ofertas)',
                precioCosto: 0,
                urlOrigen: 'https://' + mlHost + '/' + slugMl,
                imagenUrl: fotoRespaldo,
                contactoProveedor: 'Mercado Libre',
                productoAsociado: productoPrincipal
            },
            {
                nombreProveedor: 'Instagram Tiendas Venezuela (Explorar)',
                precioCosto: 0,
                urlOrigen: 'https://instagram.com' + slugMl.replace(/-/g, ''),
                imagenUrl: '',
                contactoProveedor: 'Instagram Shopping',
                productoAsociado: productoPrincipal
            },
            {
                nombreProveedor: 'TikTok Shop / Tiendas (Explorar)',
                precioCosto: 0,
                urlOrigen: 'tiktok.com' + queryEncoded,
                imagenUrl: '',
                contactoProveedor: 'TikTok Venezuela',
                productoAsociado: productoPrincipal
            }
        ];
    }
};
module.exports = { buscarProveedoresWeb };