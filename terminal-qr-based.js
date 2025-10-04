const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const P = require('pino');

async function startSocket() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const sock = makeWASocket({
        logger: P({ level: 'silent' }),
        auth: state,
    });

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            console.log('📱 Scan this QR code to log in:');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect?.error instanceof Boom) &&
                lastDisconnect.error.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Connection closed. Reconnecting...', shouldReconnect);
            if (shouldReconnect) {
                startSocket();
            }
        }

        if (connection === 'open') {
            console.log('✅ Connected to WhatsApp! Sending test message...');

            const number = '917506569225'; // Replace with your target number
            const jid = `${number}@s.whatsapp.net`;

            await sock.sendMessage(jid, { text: 'Hello from your bot 🎉' });
            console.log('✅ Test message sent!');
        }
    });

    sock.ev.on('creds.update', saveCreds);
}

startSocket();
