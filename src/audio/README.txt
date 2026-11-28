วางไฟล์เพลงประกอบ (.wav) ของคุณไว้ในโฟลเดอร์นี้ได้เลย (ไม่ต้องตั้งชื่อตายตัว หรือจะตั้งว่า bgm.wav ก็ได้)

วิธีใช้งาน:
1. นำไฟล์ .wav (รองรับ .mp3 / .ogg / .flac ด้วย) มาวางไว้ในโฟลเดอร์ E:\Archive\GenshinCountD\src\audio\
2. ระบบจะตรวจจับ เล่น และวนลูป (Loop แบบไร้รอยต่อ) ให้อัตโนมัติทั้งตอนรัน dev และตอน build
3. ปรับระดับเสียงเพลง, ปรับความดัง SFX, หรือกำหนดจุดลูปได้ในไฟล์:
   E:\Archive\GenshinCountD\src\config.ts (ที่ออบเจ็กต์ BGM)

Drop your `.wav` background music file directly into this folder (`src/audio/`).
It will be auto-detected and seamlessly looped via Web Audio API.
Adjust volume, fade-in, and loop points inside `src/config.ts` under `export const BGM`.
