const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');

function resolveFfmpegBin() {
    try {
        // Optional package: npm install ffmpeg-static 🎨
        const staticBin = require('ffmpeg-static');
        if (staticBin && fs.existsSync(staticBin)) return staticBin;
    } catch (_) {}
    return 'ffmpeg';
}

function buildWebpSticker(inputBuffer, isAnimated) {
    return new Promise((resolve, reject) => {
        const id = crypto.randomBytes(6).toString('hex');
        const inExt = isAnimated ? 'mp4' : 'jpg';
        const inputPath = path.join(config.TEMP_DIR, `${id}_in.${inExt}`);
        const outputPath = path.join(config.TEMP_DIR, `${id}_out.webp`);

        fs.writeFileSync(inputPath, inputBuffer);

        const args = isAnimated
            ? [
                  '-y',
                  '-i', inputPath,
                  '-t', '6',
                  '-vf',
                  'fps=12,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
                  '-vcodec', 'libwebp',
                  '-loop', '0',
                  '-preset', 'default',
                  '-an',
                  '-vsync', '0',
                  outputPath
              ]
            : [
                  '-y',
                  '-i', inputPath,
                  '-vf',
                  'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
                  '-vcodec', 'libwebp',
                  '-lossless', '0',
                  '-q:v', '75',
                  '-preset', 'picture',
                  '-loop', '0',
                  outputPath
              ];

        const ffmpegBin = resolveFfmpegBin();
        const ff = spawn(ffmpegBin, args, { windowsHide: true });
        let stderr = '';

        ff.on('error', (err) => {
            try {
                if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
            } catch (_) {}
            reject(new Error(`FFmpeg start failed (${ffmpegBin}): ${err.message}`));
        });

        ff.stderr.on('data', (data) => {
            stderr += data.toString();
        });

        ff.on('close', (code) => {
            try {
                if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
            } catch (_) {}

            if (code !== 0 || !fs.existsSync(outputPath)) {
                return reject(new Error(`FFmpeg failed (code ${code}): ${stderr}`));
            }

            const webpBuffer = fs.readFileSync(outputPath);
            try {
                fs.unlinkSync(outputPath);
            } catch (_) {}

            resolve(webpBuffer);
        });
    });
}

module.exports = { buildWebpSticker };