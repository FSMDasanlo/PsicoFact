const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const crypto = require('crypto');
const { construirIcs } = require('./ics');

initializeApp();
const db = getFirestore();
const groqApiKey = defineSecret('GROQ_API_KEY');

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
const iso = (d) => d.toISOString().split('T')[0];

// URL: /calendario?u=<uid>&t=<token>. Cualquier fallo responde 404 para no dar pistas.
exports.calendario = onRequest({ region: 'europe-west1', maxInstances: 5, cors: false }, async (req, res) => {
    const uid = String(req.query.u || '');
    const token = String(req.query.t || '');
    if (!/^[A-Za-z0-9]{10,64}$/.test(uid) || !/^[a-f0-9]{48,128}$/.test(token)) {
        res.status(404).send('No encontrado');
        return;
    }

    try {
        const tokenSnap = await db.doc(`usuarios/${uid}/facultativo/calendario`).get();
        const guardado = tokenSnap.exists ? tokenSnap.data().token : null;
        if (!guardado || !crypto.timingSafeEqual(hash(guardado), hash(token))) {
            res.status(404).send('No encontrado');
            return;
        }

        const hoy = new Date();
        const desde = new Date(hoy.getTime() - 60 * 86400000);
        const hasta = new Date(hoy.getTime() + 400 * 86400000);
        const [snap, blocks] = await Promise.all(['citas', 'bloqueos_agenda'].map(name =>
            db.collection(`usuarios/${uid}/${name}`)
                .where('fecha', '>=', iso(desde))
                .where('fecha', '<=', iso(hasta))
                .limit(5000)
                .get()
        ));

        const citas = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(c => c.estado !== 'cancelled');
        const reservas = blocks.docs.map(d => ({
            ...d.data(), id: d.id, esBloqueo: true, paciente: 'Supervisión / preparación'
        }));

        res.set('Content-Type', 'text/calendar; charset=utf-8');
        res.set('Content-Disposition', 'inline; filename="psicofact.ics"');
        res.set('Cache-Control', 'private, max-age=300');
        res.status(200).send(construirIcs([...citas, ...reservas]));
    } catch (e) {
        console.error('Error generando calendario', e);
        res.status(500).send('Error');
    }
});

exports.transcribirImagen = onRequest({
    region: 'europe-west1',
    maxInstances: 3,
    timeoutSeconds: 120,
    memory: '512MiB',
    cors: [
        'https://fsmdasanlo.github.io',
        'http://127.0.0.1:5501',
        'http://localhost:5501'
    ],
    secrets: [groqApiKey]
}, async (req, res) => {
    if (req.method !== 'POST') {
        res.status(405).json({ error: 'Método no permitido.' });
        return;
    }

    const authorization = String(req.get('Authorization') || '');
    const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) {
        res.status(401).json({ error: 'Debes iniciar sesión para usar la transcripción con IA.' });
        return;
    }

    try {
        await getAuth().verifyIdToken(tokenMatch[1]);
    } catch (error) {
        console.warn('Token inválido al solicitar transcripción con IA.');
        res.status(401).json({ error: 'Tu sesión ha caducado. Vuelve a iniciar sesión.' });
        return;
    }

    const imageDataUrl = req.body && req.body.imageDataUrl;
    const imageMatch = typeof imageDataUrl === 'string'
        ? imageDataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/)
        : null;
    if (!imageMatch || imageMatch[1].length > 11_200_000) {
        res.status(400).json({ error: 'La imagen no es válida o supera el tamaño permitido.' });
        return;
    }

    try {
        const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${groqApiKey.value()}`
            },
            body: JSON.stringify({
                model: 'qwen/qwen3.8-27b',
                temperature: 0.1,
                max_tokens: 3000,
                messages: [{
                    role: 'user',
                    content: [
                        {
                            type: 'text',
                            text: 'Transcribe literalmente todo el texto manuscrito o impreso que aparezca en la imagen. Conserva el idioma, las palabras y los saltos de línea. No resumas, interpretes ni añadas información. Si una parte resulta ilegible, indícala como [ilegible]. Devuelve únicamente la transcripción.'
                        },
                        {
                            type: 'image_url',
                            image_url: { url: imageDataUrl }
                        }
                    ]
                }]
            }),
            signal: AbortSignal.timeout(90_000)
        });

        if (!upstream.ok) {
            console.error('Groq rechazó la transcripción de imagen:', upstream.status);
            if (upstream.status === 429) {
                res.status(429).json({ error: 'Se ha alcanzado el límite de uso de IA. Inténtalo más tarde.' });
                return;
            }
            res.status(502).json({ error: 'El servicio de IA no pudo transcribir la imagen.' });
            return;
        }

        const result = await upstream.json();
        const text = result.choices && result.choices[0] &&
            result.choices[0].message && result.choices[0].message.content;
        if (typeof text !== 'string' || !text.trim()) {
            res.status(502).json({ error: 'La IA no devolvió una transcripción utilizable.' });
            return;
        }

        res.set('Cache-Control', 'no-store');
        res.status(200).json({ text: text.trim() });
    } catch (error) {
        console.error('Error al procesar la transcripción con IA:', error.name || 'Error');
        res.status(502).json({ error: 'No se pudo completar la transcripción con IA.' });
    }
});
