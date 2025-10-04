const express = require('express');
const path = require('path');
const P = require('pino');
const fs = require('fs-extra');
const qrcode = require('qrcode');
const { Boom } = require('@hapi/boom');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require('@whiskeysockets/baileys');

const app = express();

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));
app.use(express.static('public'));

let sock = null;
let QR_STRING = null;
let IS_CONNECTED = false;
let USER_PROFILE = null;

const logMessage = async ({ number, message, status, error = null }) => {
  const logEntry = {
    timestamp: new Date().toISOString(),
    number,
    message,
    status,
    ...(error ? { error } : {})
  };

  try {
    const logFile = 'logs/message_logs.json';
    const logs = await fs.readJson(logFile).catch(() => []);
    logs.push(logEntry);
    await fs.outputJson(logFile, logs, { spaces: 2 });
  } catch (err) {
    console.error('⚠️ Failed to write log:', err.message);
  }
};

async function safeRestartSocket() {
  console.log('♻️ Restarting socket...');
  try {
    if (sock) {
      sock.ev?.removeAllListeners?.();
      sock.ws?.close?.();
      await sock.logout?.();
      sock = null;
    }
  } catch (err) {
    console.warn('⚠️ Socket cleanup error:', err.message);
  }

  QR_STRING = null;
  IS_CONNECTED = false;
  USER_PROFILE = null;

  setTimeout(() => {
    if (!IS_CONNECTED) {
      console.log('🟢 Starting fresh socket...');
      startSocket();
    }
  }, 1000);
}

async function startSocket() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');

  sock = makeWASocket({
    logger: P({ level: 'silent' }),
    auth: state
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      QR_STRING = await qrcode.toDataURL(qr);
      IS_CONNECTED = false;
      USER_PROFILE = null;
      console.log('📸 QR code generated. Waiting for scan...');
    }

    if (connection === 'open') {
      if (!IS_CONNECTED) {
        console.log('✅ WhatsApp Connected');
        QR_STRING = null;
        IS_CONNECTED = true;
        USER_PROFILE = sock.user;
      }
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;

      console.log(`⚠️ Disconnected. Code: ${code} | Reconnect: ${shouldReconnect}`);
      IS_CONNECTED = false;
      USER_PROFILE = null;

      if (code === DisconnectReason.loggedOut) {
        console.log('🧹 Clearing auth_info...');
        await fs.remove('auth_info');
        await safeRestartSocket();
      } else if (shouldReconnect) {
        console.log('🔁 Attempting reconnect...');
        await safeRestartSocket();
      }
    }
  });

  sock.ev.on('creds.update', saveCreds);
}

startSocket();

setInterval(() => {
  if (!IS_CONNECTED) {
    console.log('⏳ Disconnected for 5 min. Retrying...');
    safeRestartSocket();
  }
}, 5 * 60 * 1000);

app.get('/qr', async (req, res) => {
  let profilePic = null;
  let about = null;
  let realNumber = null;

  if (IS_CONNECTED && sock?.user?.id) {
    try {
      profilePic = await sock.profilePictureUrl(sock.user.id, 'image');
    } catch {}
    try {
      const status = await sock.fetchStatus(sock.user.id);
      about = status?.status || '';
    } catch {}
    try {
      realNumber = sock.user.id.split(':')[0].replace(/\D/g, '');
    } catch {
      realNumber = sock.user.id;
    }
  }

  res.json({
    qr: QR_STRING,
    connected: IS_CONNECTED,
    user: sock?.user || null,
    realNumber,
    profilePic,
    about
  });
});

// app.post('/send-multiple', async (req, res) => {
//   const tasks = req.body.tasks || [];

//   for (const task of tasks) {
//     const { number, message, frequency } = task;

//     if (!number || !message) {
//       console.log(`❌ Invalid input for task:`, task);
//       await logMessage({ number: number || 'N/A', message: message || '', status: 'invalid_input' });
//       continue;
//     }

//     const jid = `${number}@s.whatsapp.net`;

//     try {
//       const [exists] = await sock.onWhatsApp(jid);

//       if (!exists?.exists) {
//         console.log(`⚠️ ${number} is not on WhatsApp`);
//         await logMessage({ number, message, status: 'not_on_whatsapp' });
//         continue;
//       }

//       await logMessage({ number, message, status: 'scheduled' });

//       setTimeout(async () => {
//         try {
//           await sock.sendMessage(jid, { text: message });
//           console.log(`✅ Sent to ${number}`);
//           await logMessage({ number, message, status: 'sent' });
//         } catch (err) {
//           console.error(`❌ Failed to send to ${number}:`, err.message);
//           await logMessage({ number, message, status: 'failed_to_send', error: err.message });
//         }
//       }, frequency * 1000);

//     } catch (err) {
//       console.error(`❗ Unexpected error with ${number}:`, err.message);
//       await logMessage({ number, message, status: 'error', error: err.message });
//     }
//   }

//   res.json({ status: '📋 All tasks processed. Logs recorded for each.' });
// });

// app.post('/send-multiple', async (req, res) => {
//   const tasks = req.body.tasks || [];

//   for (const task of tasks) {
//     const { number, message, frequency } = task;

//     if (!number || !message) {
//       console.log(`❌ Invalid input for task:`, task);
//       await logMessage({ number: number || 'N/A', message: message || '', status: 'invalid_input' });
//       continue;
//     }

//     const jid = `${number}@s.whatsapp.net`;

//     try {
//       const existsList = await sock.onWhatsApp(jid);

//       if (!Array.isArray(existsList) || !existsList[0]) {
//         console.log(`❌ WhatsApp lookup returned empty for: ${number}`);
//         await logMessage({ number, message, status: 'lookup_failed_or_invalid' });
//         continue;
//       }

//       const exists = existsList[0];
//       if (!exists.exists) {
//         console.log(`⚠️ ${number} is NOT on WhatsApp`);
//         await logMessage({ number, message, status: 'not_on_whatsapp' });
//         continue;
//       }

//       await logMessage({ number, message, status: 'scheduled' });

//       setTimeout(async () => {
//         try {
//           await sock.sendMessage(jid, { text: message });
//           console.log(`✅ Sent to ${number}`);
//           await logMessage({ number, message, status: 'sent' });
//         } catch (err) {
//           console.error(`❌ Failed to send to ${number}:`, err.message);
//           await logMessage({ number, message, status: 'failed_to_send', error: err.message });
//         }
//       }, frequency * 1000);

//     } catch (err) {
//       console.error(`❗ Exception during lookup/send for ${number}:`, err.message);
//       await logMessage({ number, message, status: 'lookup_error', error: err.message });
//     }
//   }

//   res.json({ status: '✅ Processed all tasks with full logging.' });
// });



app.post('/send-multiple', async (req, res) => {
  const tasks = req.body.tasks || [];
  const intervalSeconds = 5;
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const { number, message } = task;

    if (!number || !message) {
      console.log(`❌ Invalid input for task:`, task);
      await logMessage({ number: number || 'N/A', message: message || '', status: 'invalid_input' });
      continue;
    }

    const jid = `${number}@s.whatsapp.net`;

    try {
      const existsList = await sock.onWhatsApp(jid);

      if (!Array.isArray(existsList) || !existsList[0]) {
        console.log(`❌ WhatsApp lookup returned empty for: ${number}`);
        await logMessage({ number, message, status: 'lookup_failed_or_invalid' });
        continue;
      }

      const exists = existsList[0];
      if (!exists.exists) {
        console.log(`⚠️ ${number} is NOT on WhatsApp`);
        await logMessage({ number, message, status: 'not_on_whatsapp' });
        continue;
      }

      await logMessage({ number, message, status: 'scheduled' });

      await sock.sendMessage(jid, { text: message });
      console.log(`✅ Sent to ${number}`);
      await logMessage({ number, message, status: 'sent' });

    } catch (err) {
      console.error(`❗ Exception during lookup/send for ${number}:`, err.message);
      await logMessage({ number, message, status: 'lookup_error', error: err.message });
    }

    if (i < tasks.length - 1) {
      await delay(intervalSeconds * 1000);
    }
  }

  res.json({ status: '✅ Processed all tasks with full logging and 5s delay.' });
});


app.get('/logout', async (req, res) => {
  try {
    console.log('🔓 Logout requested...');
    await fs.remove('auth_info');
    await safeRestartSocket();
    res.json({ status: '✅ Logged out. Scan new QR.' });
  } catch (err) {
    console.error('❌ Logout failed:', err.message);
    res.status(500).json({ error: 'Logout failed' });
  }
});

app.get('/status', (req, res) => {
  res.json({
    connected: IS_CONNECTED,
    user: USER_PROFILE,
    lastUpdated: new Date().toISOString()
  });
});

app.post('/validate-number', async (req, res) => {
  try {
    const { number } = req.body;
    if (!number) return res.status(400).json({ valid: false, error: 'Number required' });

    const jid = `${number}@s.whatsapp.net`;
    const exists = await sock.onWhatsApp(jid);
    res.json({ valid: exists?.[0]?.exists || false });
  } catch (err) {
    console.error('❌ Number validation error:', err.message);
    res.status(500).json({ valid: false });
  }
});

app.post('/send-message', async (req, res) => {
  try {
    const { number, message } = req.body;
    if (!number || !message) {
      return res.status(400).json({ status: '❌ Number and message are required.' });
    }

    const jid = `${number}@s.whatsapp.net`;

    const [exists] = await sock.onWhatsApp(jid);
    if (!exists?.exists) {
      await logMessage({ number, message, status: 'not_on_whatsapp' });
      return res.status(404).json({ status: `❌ ${number} is not on WhatsApp.` });
    }

    await sock.sendMessage(jid, { text: message });
    await logMessage({ number, message, status: 'sent' });
    res.json({ status: `✅ Message sent to ${number}` });
  } catch (err) {
    console.error(`❌ Error sending to ${req.body.number}:`, err.message);
    await logMessage({ number: req.body.number, message: req.body.message, status: 'failed_to_send', error: err.message });
    res.status(500).json({ status: `❌ Failed to send message to ${req.body.number}` });
  }
});

app.get('/logs', async (req, res) => {
  try {
    const logFile = 'logs/message_logs.json';
    const logs = await fs.readJson(logFile).catch(() => []);
    res.json({ count: logs.length, logs });
  } catch (err) {
    console.error('❌ Error reading logs:', err.message);
    res.status(500).json({ error: 'Failed to read message logs.' });
  }
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
