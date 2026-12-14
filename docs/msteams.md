# การเชื่อมต่อ Microsoft Teams (Hermes MCP + แจ้งเตือนรายวิชา)

Axercise Workspace เชื่อมต่อ Microsoft Teams ใน 2 บทบาทพร้อมกัน:

1. **Hermes MCP Server (`msteams`)** — ติดตั้งให้ทั้ง `Hermes`, `Secretary` และ `Developer` อัตโนมัติผ่าน `bin/runtime.mjs` (`scripts/msteams-mcp.mjs`) ทำให้สั่ง Hermes อ่านแจ้งเตือนรายวิชา ตรวจทีม/ช่อง แชท การบ้าน และกดรับทราบแจ้งเตือนได้จากทั้งหน้าเว็บและ Discord
2. **ระบบตรวจจับและแจ้งเตือนรายวิชาอัตโนมัติ** — ทำงานบน background daemon ของ Axercise Workspace และส่งแจ้งเตือนพร้อมกันทั้ง:
   - **Windows Desktop Toast** (`bin/desktop-notifications.mjs`) — เด้งแม้ปิดแท็บเบราว์เซอร์เมื่อ Axercise ทำงานอยู่
   - **ศูนย์แจ้งเตือนใน Axercise Workspace** (ปุ่มกระดิ่งมุมขวาล่าง + ป๊อปอัป + แท็บ `MS Teams`)
   - **Discord** ผ่านบอท Secretary ไปยังห้องแจ้งเตือนที่ตั้งค่าไว้ พร้อม Reaction `✅` (รับทราบ) และ `💤` (เลื่อน 10 นาที สำหรับเรื่องด่วนมาก)

## กติกาการแจ้งเตือนรายวิชา

- **เรื่องสำคัญ (แจ้งทันที 1 ครั้ง):** การบ้าน/งานใหม่, กำหนดส่ง/เดดไลน์, ประกาศคะแนน/เกรด, สไลด์/เอกสารเรียน, ประกาศในช่องรายวิชา, `@mention` ในทีมรายวิชา, Teams Education Assignments
- **เรื่องด่วนมาก (แจ้งทันทีและเตือนซ้ำทุก 10 นาทีจนกว่าจะกดรับทราบ):** งดคลาส/ยกคลาส, ย้ายห้อง/เปลี่ยนเวลาเรียน, สอบย่อย/สอบกลางภาค/สอบปลายภาค/ห้องสอบ, เปลี่ยนกำหนดส่งเร่งด่วน/ส่งภายในวันนี้, เช็คชื่อด่วน, ข้อความระดับ `Urgent`
- **AI ช่วยคัดกรอง (เปิดเป็นค่าเริ่มต้น):** เมื่อมีข้อความในทีมรายวิชาที่ไม่ชัดเจนว่าเป็นเรื่องสำคัญหรือไม่ ระบบจะใช้ผู้ให้บริการ AI ที่ตั้งค่าไว้ช่วยประเมินความสำคัญและสรุปภาษาไทย 1 ประโยค โดยแยกข้อความจาก Teams ไว้ในแท็กข้อมูลภายนอกเพื่อป้องกัน prompt injection

## วิธีเชื่อมต่อ

เปิด **ตั้งค่า Workspace → แท็บ `MS Teams`** แล้วเลือกใช้ได้ 1 หรือทั้ง 2 ช่องทางพร้อมกัน:

### ช่องทางที่ 1: Microsoft Graph OAuth (อ่านทีม ช่อง แชท และงานอัตโนมัติ)

1. สร้าง App Registration ใน Microsoft Entra ID (Azure Portal)
2. เพิ่ม Delegated Permissions:
   - `offline_access`, `openid`, `profile`, `User.Read`
   - `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`, `Chat.Read`
   - (ไม่บังคับ) `EduAssignments.Read` สำหรับการบ้านใน Teams Education
3. ตั้ง Redirect URI เป็น `http://127.0.0.1:3210/api/msteams/callback` หรือเปิด **Allow public client flows** เพื่อใช้ปุ่ม **เชื่อมด้วย Device Code**
4. กรอก `Tenant ID` (`common` หรือโดเมน/Tenant ID ของมหาวิทยาลัย) และ `Application (Client) ID` แล้วกด **บันทึกค่า Graph** และ **เชื่อมบัญชี Microsoft Teams**

### ช่องทางที่ 2: Teams Workflows / Power Automate Webhook (ไม่ต้องใช้สิทธิ์ Admin ของมหาวิทยาลัย)

หากบัญชีมหาวิทยาลัยจำกัดสิทธิ์ Graph API (`Admin Consent required`):

1. เปิด **Teams Workflows Inbound Webhook** ในแท็บ `MS Teams` แล้วกด **สร้าง Webhook Secret**
2. เปิดแอป **Workflows** ใน Microsoft Teams (Power Automate)
3. สร้างโฟลว์ Trigger เช่น **When a new channel message is added** หรือ **When someone mentions me**
4. เพิ่ม Action **HTTP (POST)** ไปที่ `/api/msteams/webhook` (หากส่งจากคลาวด์ให้ใช้ Tunnel เช่น Cloudflare Tunnel ชี้มายัง `http://127.0.0.1:3210`) พร้อม Header:
   - `X-Axercise-Teams-Secret: <Secret ที่สร้างไว้>`
   - `Content-Type: application/json`

## ทดสอบการทำงานทันที

กดปุ่ม **ทดสอบแจ้งเตือน (สำคัญ)** หรือ **ทดสอบแจ้งเตือน (ด่วนมาก)** ในแท็บ `MS Teams` หรือปุ่ม **ทดสอบ MS Teams** ในศูนย์แจ้งเตือน เพื่อตรวจการเด้งบน Windows, ป๊อปอัปใน Axercise Workspace และข้อความใน Discord ได้ทันที
