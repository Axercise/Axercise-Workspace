# เชื่อม AI และเลือกโมเดล

เปิด **☰ → ตั้งค่า → AI** เลือกผู้ให้บริการ วาง API Key แล้วกด **บันทึก Key** ระบบจะโหลดรายชื่อโมเดลของค่ายนั้น เลือกโมเดลแล้วกด **ใช้เป็นค่าเริ่มต้น** ใช้ช่องค้นหาเพื่อกรองรายการ หรือเปิด **ระบุชื่อโมเดลเอง** หาก endpoint ไม่เปิดรายการโมเดล

บันทึกได้หลายค่ายพร้อมกัน สลับค่ายและ Model ID เฉพาะการสนทนาจากตัวเลือกใต้ช่องพิมพ์ได้ การเปลี่ยนค่าเริ่มต้นมีผลกับ Agent และงาน AI ที่เริ่มครั้งถัดไป รวมถึง Developer ในหน้า Code และเครื่องมือการเรียน การเปลี่ยนค่ายไม่ได้ติดตั้ง Codex CLI หรือเปลี่ยนบัญชีของ CLI ใน Terminal

## ผู้ให้บริการ

| ตัวเลือก | วิธีเชื่อม |
| --- | --- |
| ChatGPT / Codex | กด **เข้าสู่ระบบผ่าน Hermes** แล้วยืนยันบัญชีแต่ละ Agent ในหน้าต่างที่เปิดขึ้น |
| OpenRouter | API Key หรือปุ่ม **เข้าสู่ระบบ OpenRouter** เพื่ออนุมัติการออก Key ให้ Workspace |
| Google Gemini | API Key จาก [Google AI Studio](https://aistudio.google.com/apikey) |
| Anthropic / Claude | API Key จาก [Claude Console](https://platform.claude.com/settings/keys) หรือเส้นทางเข้าสู่ระบบที่ Hermes รองรับและบัญชีมีสิทธิ์ใช้ |
| xAI / Grok · API | API Key จาก [xAI Console](https://console.x.ai/) |
| xAI / Grok · บัญชี | เข้าสู่ระบบผ่าน Hermes โดยใช้บัญชีที่มีสิทธิ์ตามข้อกำหนดของผู้ให้บริการ |
| Qwen / Alibaba Cloud | DashScope API Key พร้อมเลือกภูมิภาคให้ตรงกับ Key |
| OpenAI · API Key | API Key จาก [OpenAI Platform](https://platform.openai.com/api-keys) แยกจากการเข้าสู่ระบบ ChatGPT |
| DeepSeek | API Key จาก [DeepSeek Platform](https://platform.deepseek.com/api_keys) |
| Custom / OpenAI-compatible | Base URL และ API Key ของบริการนั้น เว้น Key ว่างได้สำหรับ local server ที่ไม่บังคับยืนยันตัวตน |

Gemini ใช้ AI Studio API Key (รองรับทั้งรูปแบบใหม่ `AQ.` และ `AIza`) ไม่ใช่ล็อกอินสมาชิก Gemini บัญชี Google AI Studio Free Tier ใช้ได้เฉพาะโมเดลที่เปิดโควตาฟรี เช่น `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` และ `gemini-4-hydrogen` ส่วนโมเดลกลุ่ม Paid เช่น `gemini-4-neon`, `gemini-4-carbon` และกลุ่ม Pro จะคืนค่า HTTP 429 (`limit: 0`) จนกว่าจะเปิด Billing ใน Google AI Studio หรือเลือกใช้งานผ่าน OpenRouter (`google/gemini-4-neon`, `google/gemini-4-carbon`) ส่วน Qwen OAuth แบบเดิมยุติบริการแล้ว ให้ใช้ Qwen Cloud แทน ดูวิธีและสิทธิ์ของแต่ละบัญชีใน [คู่มือ Providers ของ Hermes](https://hermes-agent.nousresearch.com/docs/integrations/providers) โควตา ค่าใช้จ่าย และการรองรับเครื่องมือ/ภาพขึ้นอยู่กับบัญชีและโมเดลที่เลือก

Custom endpoint ต้องรองรับ OpenAI-compatible chat completions เช่น `https://your-api.example/v1` หรือ `http://127.0.0.1:1234/v1` สำหรับบริการในเครื่อง การเชื่อม server ภายนอกใช้ HTTPS ใส่ Key ในช่อง Key แยกจาก URL

หากติดตั้ง Hermes แบบไม่รวมส่วนเสริม Claude ต้องมีแพ็กเกจ Anthropic ใน Python environment ของ Hermes ด้วย เช่น รัน `uv pip install --python "C:\path\to\hermes-agent\venv\Scripts\python.exe" "anthropic>=0.39.0"` โดยเปลี่ยนพาธให้ตรงกับเครื่อง Gemini และบริการ OpenAI-compatible ใช้ตัวเชื่อมที่ Hermes มีอยู่

## การล็อกอิน

OpenRouter เปิดหน้าต่างอนุมัติบนเว็บไซต์ของ OpenRouter เมื่อยืนยันแล้วจะกลับมาที่ Workspace โดยไม่ต้องคัดลอก Key เอง ระบบใช้ PKCE S256 พร้อมตรวจสถานะและเบราว์เซอร์ที่เริ่มรายการ ตาม [OpenRouter OAuth](https://openrouter.ai/docs/guides/overview/auth/oauth) ต้องอนุญาต pop-up และเปิด Workspace ค้างไว้ระหว่างยืนยัน

ปุ่มเข้าสู่ระบบผ่าน Hermes เปิดหน้าต่างในเครื่องและทำทีละโปรไฟล์ ระบบหยุด Gateway ชั่วคราวระหว่างแก้บัญชี แล้วเปิด Workspace กลับเมื่อเสร็จ ใช้คำสั่งเหล่านี้แทนปุ่มได้:

```powershell
axercise login --provider openai-codex
axercise login --provider anthropic
axercise login --provider xai-oauth
axercise login developer --provider openai-codex
```

คำสั่งแบบระบุ provider เชื่อมบัญชีเท่านั้น กลับมาเลือกโมเดลและค่าเริ่มต้นในหน้าตั้งค่า หากปิดหน้าต่างล็อกอินกลางคันให้เปิด `axercise` ใหม่ บัญชีและการสมัครสมาชิกต้องรองรับวิธีเชื่อมที่ Hermes/ผู้ให้บริการอนุญาต

## Key และการตรวจการเชื่อมต่อ

- Key เก็บใน `.axercise/config.json` บนเครื่องนี้ ไม่ส่งกลับไปเติมในช่อง Key และไม่เก็บใน localStorage เว้นช่องว่างเมื่อบันทึกเพื่อใช้ Key เดิม กด **ลบ Key** เพื่อลบการเชื่อมแบบ Key ของค่ายนั้น
- API Key ที่บันทึกใช้ร่วมกับ Hermes, Secretary และ Developer ส่วน OAuth ความจำ และ Session ยังคงแยกตามโปรไฟล์ ลบ Key ไม่ได้ออกจากบัญชี OAuth ที่เคยเชื่อมไว้
- ไฟล์ตั้งค่าและบัญชีเป็นข้อมูลลับบนดิสก์ ไม่ได้เข้ารหัสด้วยรหัสผ่านแยก `.axercise/` ถูกกันออกจาก Git อย่านำโฟลเดอร์นี้ไปเผยแพร่หรือแนบในการรายงานปัญหา
- **โหลดโมเดล / ตรวจการเชื่อมต่อ** อ่านรายการโมเดล ไม่ส่งข้อความเข้า AI การโหลดสำเร็จไม่ได้รับรองว่าแต่ละโมเดลมีเครดิตหรือสิทธิ์ใช้ครบทุกเครื่องมือ
- **ทดสอบโมเดลจริง** ส่งคำสั่งสั้น 1 ครั้งเมื่อผู้ใช้กดเอง เพื่อตรวจว่าโมเดลที่เลือกพร้อมตอบกลับและไม่ติด 503 โหลดสูงหรือ 429 โควตาเต็ม (ระบบตรวจสถานะอัตโนมัติทุก 2 นาทียังคงไม่ส่งข้อความเข้า AI เพื่อประหยัดโควตา)
- รายชื่อโมเดลอ่านจาก API ปัจจุบันและแคชประมาณหนึ่งนาที กดโหลดอีกครั้งหลังแก้สิทธิ์/โควตา ถ้ารายการไม่เปิดให้บัญชีคุณ ใช้ Model ID จากผู้ให้บริการได้
- ถ้าได้รับ 401 ให้ตรวจ Key, 403 ให้ตรวจสิทธิ์/ภูมิภาค, 402 ให้ตรวจเครดิต และ 429 ให้รอหรือดูโควตา รายละเอียด error จากผู้ให้บริการจะไม่ถูกนำมาแสดงพร้อม Key

เอกสาร API สำหรับตรวจชื่อโมเดล: [Gemini](https://ai.google.dev/api/models), [Claude](https://platform.claude.com/docs/en/api/models/list), [xAI](https://docs.x.ai/developers/models), [Qwen](https://www.alibabacloud.com/help/en/model-studio/models)
