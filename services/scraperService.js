const { GoogleGenerativeAI } = require('@google/generative-ai');

// Inicializar el SDK tradicional
const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

/**
 * Normaliza enlaces de Instagram/TikTok asegurando que incluyan el usuario si fue extraído.
 */
const normalizarUrl = (urlRaw, nombreProveedor, productoFallback) => {
    let url = (urlRaw || '').trim();
    const nombre = (nombreProveedor || '').trim();

    // Si por error quedó alguna llave literal sin interpolar
    if (!url || url.includes('{') || url.includes('}')) {
        const slug = encodeURIComponent(productoFallback || 'producto').replace(/%20/g, '-');
        return `https://mercadolibre.com.ve/{slug}`;
    }

    const matchHandle = nombre.match(/@([a-zA-Z0-9._]+)/) || url.match(/@([a-zA-Z0-9._]+)/);
    const usuarioLimpio = matchHandle ? matchHandle[1] : null;

    if (url.includes('instagram.com') && /^https?:\/\/(www\.)?instagram\.com\/?$/i.test(url) && usuarioLimpio) {
        return `https://instagram.com/{usuarioLimpio}`;
    }

    if (url.includes('tiktok.com') && /^https?:\/\/(www\.)?tiktok\.com\/?$/i.test(url) && usuarioLimpio) {
        return `https://tiktok.com/{usuarioLimpio}`;
    }

    return url;
};
/**
 * Busca proveedores, los mejores precios y enlaces reales (Mercado Libre, Web, IG, TikTok).
 * @param {Array} listaProductos - Array con objetos [{cantidad, productoDetalle}, ...]
 */
const buscarProveedoresWeb = async (listaProductos) => {
    const productoPrincipal = (listaProductos && listaProductos.length > 0)
        ? listaProductos[0].productoDetalle
        : 'Artículo solicitado';

    try {
        const productosString = listaProductos.map(p => `${p.cantidad}x ${p.productoDetalle}`).join(', ');
        console.log(`🔎 [GEMINI SEARCH]: Buscando mejores precios en Mercado Libre, Web y Redes para: [${productosString}]...`);

        // Usamos gemini-2.5-flash-lite para evitar el límite 429 de gemini-2.5-flash
        const modeloBusqueda = ai.getGenerativeModel(
            { model: 'gemini-3.5-flash-lite' },
            { apiVersion: 'v1beta' }
        );

        const promptBusqueda = `
            Actúa como un especialista en compras en Venezuela y Latinoamérica.
            Necesito cotizar los siguientes artículos al precio MÁS BARATO posible:
            """
            ${productosString}
            """
            
            Busca en Google resultados reales en:
            1. **Mercado Libre Venezuela** (mercadolibre.com.ve / https://mercadolibre.com.ve)
            2. **Tiendas online y distribuidores locales o internacionales**
            3. **Cuentas comerciales de Instagram y TikTok** (incluyendo su @usuario exacto)

            Extrae 4 opciones distintas ordenadas de la más barata a la más cara.
            Para cada opción indica:
            - Nombre de la tienda o @usuario.
            - Precio unitario exacto en dólares (USD).
            - Enlace directo completo (URL real encontrada).
            - Producto al que corresponde.
        `;

        const resultadoBusqueda = await modeloBusqueda.generateContent({
            contents: [{ role: 'user', parts: [{ text: promptBusqueda }] }],
            tools: [{ googleSearch: {} }]
        });

        const textoCrudoDeInternet = resultadoBusqueda.response.text();

        // Extraemos los enlaces reales verificados del Grounding de Google Search
        const chunks = resultadoBusqueda.response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const enlacesRealesGoogle = chunks
            .map(c => c.web ? `- ${c.web.title}: ${c.web.uri}` : null)
            .filter(Boolean)
            .join('\n');

        console.log(`🧠 [GEMINI SEARCH]: Datos recopilados (${chunks.length} fuentes web). Estructurando JSON...`);

        // Pausa breve de 1.5s para cuidar el RPM
        await new Promise(resolve => setTimeout(resolve, 1500));

        const promptParser = `
            Convierte los resultados de búsqueda en un array JSON siguiendo estrictamente el esquema.
            Usa los ENLACES VERIFICADOS DE GOOGLE cuando coincidan con la tienda o publicación de Mercado Libre.
            Si una fuente es Instagram o TikTok, asegúrate de que urlOrigen tenga el formato "https://instagram.com" o "https://tiktok.com".

            RESULTADOS DE BÚSQUEDA:
            """
            ${textoCrudoDeInternet}
            """

            ENLACES VERIFICADOS DE GOOGLE:
            """
            ${enlacesRealesGoogle}
            """
        `;

        const resultadoFinalJson = await modeloBusqueda.generateContent({
            contents: [{ role: 'user', parts: [{ text: promptParser }] }],
            generationConfig: {
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'ARRAY',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            nombreProveedor: { type: 'STRING' },
                            precioCosto: { type: 'NUMBER' },
                            urlOrigen: { type: 'STRING' },
                            contactoProveedor: { type: 'STRING' },
                            productoAsociado: { type: 'STRING' }
                        },
                        required: ['nombreProveedor', 'precioCosto', 'urlOrigen', 'contactoProveedor', 'productoAsociado'],
                    }
                }
            }
        });

        let proveedoresFormateados = JSON.parse(resultadoFinalJson.response.text());

        proveedoresFormateados = proveedoresFormateados
            .map(item => ({
                ...item,
                urlOrigen: normalizarUrl(item.urlOrigen, item.nombreProveedor, item.productoAsociado || productoPrincipal)
            }))
            .sort((a, b) => (a.precioCosto || 0) - (b.precioCosto || 0));

        console.log(`✅ [GEMINI SEARCH]: Éxito. ${proveedoresFormateados.length} ofertas ordenadas por menor precio.`);
        return proveedoresFormateados;

    } catch (error) {
        console.error('❌ [GEMINI SEARCH ERROR]: Falló búsqueda IA, generando enlace limpio de Mercado Libre:', error.message);

        // Slug limpio con guiones para Mercado Libre Venezuela (ej: teclado-macbook-pro)
        const slugMl = encodeURIComponent(productoPrincipal.toLowerCase().trim()).replace(/%20/g, '-');

        return [
            {
                nombreProveedor: 'Mercado Libre Venezuela (Ver ofertas)',
                precioCosto: 0,
                urlOrigen: `https://mercadolibre.com.ve/{slugMl}`,
                contactoProveedor: 'Mercado Libre',
                productoAsociado: productoPrincipal
            }
        ];
    }
};

module.exports = { buscarProveedoresWeb };
