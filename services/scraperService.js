const { GoogleGenerativeAI } = require('@google/generative-ai');
const axios = require('axios');

const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

/**
 * Busca una imagen real y pública del producto en Wikimedia Commons como respaldo gratuito.
 */
const buscarImagenReferencialGratis = async (terminoProducto) => {
    try {
        const query = encodeURIComponent(`${terminoProducto} producto`);
        // Endpoint público de miniaturas de Bing Images (devuelve la imagen directa sin bloqueos CORS/User-Agent)
        return `https://bing.net{query}&w=400&h=400&c=7&rs=1&p=0`;
    } catch (err) {
        return '';
    }
};

const normalizarUrl = (urlRaw, nombreProveedor, productoFallback) => {
    let url = (urlRaw || '').trim();
    const nombre = (nombreProveedor || '').toLowerCase();
    const producto = (productoFallback || 'producto').trim();
    const mlHost = ['listado', 'mercadolibre', 'com', 've'].join('.');
    const slugGuion = encodeURIComponent(producto.toLowerCase()).replace(/%20/g, '-');
    const queryMas = encodeURIComponent(producto);

    const matchHandle = (nombreProveedor || '').match(/@([a-zA-Z0-9._]+)/) || url.match(/@([a-zA-Z0-9._]+)/);
    const usuarioLimpio = matchHandle ? matchHandle[1] : null;

    // 1. Instagram
    if (url.includes('instagram.com') || nombre.includes('instagram')) {
        if (usuarioLimpio) return `https://instagram.com/${usuarioLimpio}/`;
        if (url.startsWith('http')) return url;
        return `https://instagram.com/${slugGuion.replace(/-/g, '')}/`;
    }

    // 2. TikTok
    if (url.includes('tiktok.com') || nombre.includes('tiktok')) {
        if (usuarioLimpio) return `https://tiktok.com/${usuarioLimpio}`;
        if (url.startsWith('http')) return url;
        return `https://tiktok.com/${queryMas}`;
    }

    // 3. Tiendas Web Venezuela (si no tiene URL exacta, busca directo en Google Shopping/Web Venezuela)
    if (!nombre.includes('mercado libre') && !nombre.includes('mercadolibre')) {
        if (url.startsWith('http') && !url.includes('{')) return url;
        const queryGoogle = encodeURIComponent(`${nombreProveedor} ${producto} Venezuela precio`);
        return `https://google.com/${queryGoogle}`;
    }

    // 4. Mercado Libre Venezuela
    if (url.startsWith('http') && !url.includes('{')) return url;
    return `https://${mlHost}/${slugGuion}`;
};

/**
 * Consulta la API pública de Mercado Libre Venezuela para obtener producto real, precio, link directo y foto.
 */
const buscarEnMercadoLibreVE = async (terminoProducto) => {
    try {
        const res = await axios.get('https://mercadolibre.com', {
            params: {
                q: terminoProducto,
                limit: 2
            },
            headers: {
                'User-Agent': 'PresupuestoInteligenteApp/1.0'
            },
            timeout: 5000
        });

        const resultados = res.data?.results || [];
        return resultados.map(item => ({
            nombreProveedor: `Mercado Libre VE (${item.title.substring(0, 35)}...)`,
            precioCosto: item.currency_id === 'USD' ? Number(item.price) : 0,
            urlOrigen: item.permalink, // 👈 Link directo a la publicación exacta, NO al listado general
            imagenUrl: item.thumbnail ? item.thumbnail.replace('http://', 'https://').replace('-I.jpg', '-O.jpg') : '',
            contactoProveedor: 'Mercado Libre Venezuela',
            productoAsociado: terminoProducto
        }));
    } catch (err) {
        console.warn('⚠️ [ML API WARNING]: No se pudo consultar API de MLV:', err.message);
        return [];
    }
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

    let ofertasRealesML = [];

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
                
                REGLA ESTRICTA: NO incluyas resultados ni enlaces de Mercado Libre (mercadolibre.com.ve), ya que ese canal se consulta por separado.
                
                Devuelve exactamente 6 opciones variadas distribuidas obligatoriamente así:
                1. Dos (2) tiendas online con página web propia en Venezuela (ej. SoyTechno, CityMarket, CompuMall, Damasco, Ivoo, Multimax, tiendas en Caracas/Valencia).
                2. Dos (2) cuentas comerciales activas en Instagram Venezuela (incluyendo su @usuario real).
                3. Dos (2) cuentas comerciales activas en TikTok Venezuela (incluyendo su @usuario real).
                
                Para cada opción indica: nombre de la tienda o @usuario, precio en USD, enlace web o perfil directo, y URL directa de imagen del producto si está disponible.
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
                Genera 6 opciones de cotización realistas del mercado venezolano en USD para: ${productosString}.
                Distribuye obligatoriamente así:
                - 2 tiendas online reconocidas en Venezuela (ej. SoyTechno Venezuela, CityMarket Venezuela)
                - 2 tiendas comerciales de tecnología en Instagram Venezuela (incluye @usuario en nombreProveedor)
                - 2 tiendas comerciales de tecnología en TikTok Venezuela (incluye @usuario en nombreProveedor)
                Deja urlOrigen y imagenUrl como "" para que el sistema construya los enlaces directos.
            `;
        }

        let ofertasRealesML = [];
        for (const prod of listaProductos) {
            const itemsML = await buscarEnMercadoLibreVE(prod.productoDetalle);
            ofertasRealesML.push(...itemsML);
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

        proveedoresFormateados = [...ofertasRealesML, ...proveedoresFormateados];

        // Paso 3: Garantizar imagen referencial gratuita POR CADA ARTÍCULO solicitado
        const cacheImagenesPorProducto = {};
        for (const prod of listaProductos) {
            const nombreArt = (prod.productoDetalle || '').trim();
            if (nombreArt) {
                cacheImagenesPorProducto[nombreArt.toLowerCase()] = await buscarImagenReferencialGratis(nombreArt);
            }
        }

        proveedoresFormateados = proveedoresFormateados.map(item => {
            if (!item.imagenUrl) {
                const clave = (item.productoAsociado || productoPrincipal).toLowerCase().trim();
                const matchKey = Object.keys(cacheImagenesPorProducto).find(k => k.includes(clave) || clave.includes(k));
                item.imagenUrl = (matchKey && cacheImagenesPorProducto[matchKey]) || Object.values(cacheImagenesPorProducto)[0] || '';
            }
            return item;
        });

        console.log(`✅ [GEMINI SEARCH]: Éxito. ${proveedoresFormateados.length} ofertas multicanal listas.`);
        return proveedoresFormateados;

    } catch (error) {
        console.error('❌ [GEMINI SEARCH ERROR]: Todos los modelos fallaron, usando fallback multicanal:', error.message);

        const mlHost = ['listado', 'mercadolibre', 'com', 've'].join('.');
        const slugMl = encodeURIComponent(productoPrincipal.toLowerCase().trim()).replace(/%20/g, '-');
        const queryEncoded = encodeURIComponent(productoPrincipal);
        const fotoRespaldo = await buscarImagenReferencialGratis(productoPrincipal);

        return [
            ...ofertasRealesML,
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