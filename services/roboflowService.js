const axios = require('axios');
const fs = require('fs');

/**
 * Envía una imagen a Roboflow para detectar artículos, precios o líneas de ticket.
 * @param {string} imageInput - Ruta local del archivo, string Base64 o URL pública de la imagen.
 * @param {boolean} isUrl - Indica si imageInput es una URL pública (por defecto false).
 * @param {number} minConfidence - Umbral mínimo de confianza de 0 a 1 (ej. 0.45 = 45%).
 * @returns {Promise<Object>} Lista de detecciones filtradas y respuesta cruda.
 */
const detectarArticulosConRoboflow = async (imageInput, isUrl = false, minConfidence = 0.45) => {
  const apiKey = process.env.ROBOFLOW_API_KEY;
  const modelId = process.env.ROBOFLOW_MODEL_ID;

  if (!apiKey || !modelId) {
    throw new Error('Faltan las variables de entorno ROBOFLOW_API_KEY o ROBOFLOW_MODEL_ID');
  }

  const host = ['serverless', 'roboflow', 'com'].join('.');
  const endpoint = 'https://' + host + '/' + modelId;

  try {
    let response;

    if (isUrl) {
      // Opción A: Inferencia desde una URL (ej. imagen subida a Cloudinary o recibida por WhatsApp)
      response = await axios({
        method: 'POST',
        url: endpoint,
        params: {
          api_key: apiKey,
          image: imageInput
        }
      });
    } else {
      // Opción B: Inferencia desde ruta local (req.files / multer) o string Base64
      let base64Image = imageInput;
      
      // Si es una ruta de archivo existente en el servidor, la leemos y convertimos a Base64
      if (fs.existsSync(imageInput)) {
        base64Image = fs.readFileSync(imageInput, { encoding: 'base64' });
      } else {
        // Limpiar prefijo data:image/...;base64, en caso de que venga desde el frontend
        base64Image = base64Image.replace(/^data:image\/\w+;base64,/, '');
      }

      response = await axios({
        method: 'POST',
        url: endpoint,
        params: {
          api_key: apiKey
        },
        data: base64Image,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      });
    }

    const predictions = response.data.predictions || [];

    // Filtrar detecciones por confianza mínima y estructurar para el flujo de Gemini
    const deteccionesValidadas = predictions
      .filter((pred) => pred.confidence >= minConfidence)
      .map((pred) => ({
        etiqueta: pred.class, // ej: 'product_item', 'price_tag', 'receipt_line'
        confianza: Number((pred.confidence * 100).toFixed(2)),
        coordenadas: {
          x: pred.x,
          y: pred.y,
          width: pred.width,
          height: pred.height
        }
      }));

    return {
      ok: true,
      totalDetectados: deteccionesValidadas.length,
      detecciones: deteccionesValidadas,
      dimensionesImagen: response.data.image
    };

  } catch (error) {
    const errorDetail = error.response ? error.response.data : error.message;
    console.error('[RoboflowService Error]:', errorDetail);
    throw new Error(`Error al procesar imagen en Roboflow: ${JSON.stringify(errorDetail)}`);
  }
};

module.exports = {
  detectarArticulosConRoboflow
};
