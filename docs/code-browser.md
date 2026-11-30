# Browser ในหน้า Code

เปิดโปรเจกต์ → กด **Browser** บนแถบข้าง Terminal จะได้เบราว์เซอร์ Chromium แบบ headless ที่ส่งภาพจริงเข้ามาใน Workspace แต่ละโปรเจกต์มีแท็บ คุกกี้ และโปรไฟล์ของตัวเอง เก็บไว้ใน `.axercise/code/browser/` บนเครื่อง ไม่ใช้โปรไฟล์ Chrome ส่วนตัว

ครั้งแรกหลัง clone ให้รัน `npm ci` และ `npm run setup:browser` เพื่อติดตั้ง Chromium ให้ตรงรุ่น จากนั้น `npm run build` แล้วเปิดด้วย `axercise` สำหรับเครื่องที่เปิด Axercise อยู่แล้ว ให้ `axercise restart` หลังอัปเดต

## เปิดเว็บไซต์และรับช่วงควบคุม

1. เริ่ม dev server ของโปรเจกต์ใน Terminal ตามคำสั่งของโปรเจกต์ เช่น `npm run dev`
2. กด **Browser** ใส่ URL เช่น `http://localhost:3000` แล้วกด **Go**
3. ลากขอบซ้ายของแผงเพื่อปรับความกว้าง หรือกดปุ่มขยายเพื่อดูเต็มพื้นที่ มีแท็บ ปุ่มย้อนกลับ โหลดใหม่ และขนาด Desktop / Tablet / Mobile
4. กด **ควบคุมเอง** เพื่อคลิก ลาก เลื่อน พิมพ์ภาษาไทย และวางข้อความบนหน้า แล้วกด **คืนให้ AI** เมื่อต้องการให้ AI ทำต่อ

กด **แยก Browser เป็นหน้าต่างใหม่** ที่หัวแผงเพื่อย้ายไปอีกจอหรือจัดวางข้างหน้า Code ได้ หน้าต่างแยกปรับขนาดด้วยขอบหน้าต่างและขยายด้วยปุ่มของ Windows ใช้ Browser Session แท็บ และการควบคุมเดิมต่อเนื่อง พื้นที่โค้ดในเว็บหลักจะขยายกลับให้เต็มความกว้าง กด **กลับเข้าเว็บ** ได้จากทั้งสองหน้าต่าง หรือปิดหน้าต่างแยกเพื่อดึงแผงกลับอัตโนมัติ การปิดหน้า Code หรือซ่อนแผงจะปิดหน้าต่างแยก โดย Browser ของ AI ยังทำงานเบื้องหลังตามเดิม

การรับช่วงควบคุมจะกันคำสั่ง AI ใหม่ หากคำสั่งปัจจุบันยังทำงานอยู่ ให้รอจนจบก่อนคลิกหน้า การซ่อนแผงด้วย × ยังคง Browser และงานของ AI ไว้ ปุ่มสี่เหลี่ยม **หยุด Browser** ปิดเฉพาะ Browser ของโปรเจกต์นั้น เปิดใหม่เพื่อใช้โปรไฟล์เดิมได้ `axercise stop` หยุดบริการ Browser ทั้งหมด เปิดพร้อมกันได้สูงสุดสามโปรเจกต์

ภาพในแผงเป็นภาพจากหน้าจอจริงผ่าน CDP screencast ไม่ใช่ iframe จึงแสดงเว็บไซต์ที่ปิดการฝัง iframe ได้ การทดสอบยังใช้ Playwright สำหรับอ่านองค์ประกอบ คลิก ตรวจผล ดู Console/Network และถ่ายภาพตามที่ AI ต้องการ Live Preview ช่วยให้มองเห็นการทดสอบ แต่ไม่ได้แทนเครื่องมือเหล่านี้

## Codex CLI และประวัติเดิม

ติดตั้ง Codex CLI และเข้าสู่ระบบบนเครื่องก่อน จากนั้นเปิด **CMD ใหม่ในหน้า Code** แล้วใช้ `codex` หรือ `codex resume` / `codex resume --all` ตามเดิม Workspace ใส่การตั้งค่า MCP `workspace_browser` เฉพาะกระบวนการ Codex ที่เปิดจาก Terminal นี้ โดยระบุโปรเจกต์ตรงกับโฟลเดอร์ที่เลือก เครื่องมือภายในชื่อ `browser_navigate`, `browser_snapshot` และเครื่องมือ Playwright อื่น ๆ

ถ้ามี MCP `playwright` ใน config ของบัญชีอยู่แล้ว ตัว launcher จะปิดเซิร์ฟเวอร์ชื่อนั้นเฉพาะการรันนี้ เพื่อให้เลือก `workspace_browser` สำหรับหน้าในแผง ไม่เขียนทับ config หลัก ไม่ย้ายประวัติ ไม่เปลี่ยนโมเดลหรือสิทธิ์อนุมัติ คำสั่งและการแก้ config ที่ผู้ใช้ระบุเองยังมีผลตาม Codex CLI

ลองสั่ง: “ใช้ workspace_browser เปิด http://localhost:3000 ตรวจฟอร์มนี้ แล้วแก้จนใช้งานได้” และตรวจด้วย `codex mcp get workspace_browser --json` ได้โดยไม่ส่งข้อความเข้าโมเดล

Codex ที่รันอยู่ก่อนอัปเดตต้องออกแล้ว resume ใหม่ใน CMD ใหม่เพื่อรับการเชื่อม MCP หากติดตั้ง Codex แบบ npm หรือมี `codex.exe` ใน PATH จะตรวจพบอัตโนมัติ Terminal ที่เปิดจากแอปอื่นยังใช้การตั้งค่าเดิมของแอปนั้น

## Hermes และ MCP client อื่น

Axercise เพิ่ม MCP `workspace_browser` ให้โปรไฟล์ Hermes ทั้งสามผ่าน stdio bridge อัตโนมัติหลัง restart ให้เปิด Browser ของโปรเจกต์ที่ต้องการใน Code ก่อน Hermes จะใช้โปรเจกต์ที่เปิด Browser ล่าสุด ส่วน Codex จากหน้า Code ผูกกับโปรเจกต์ของ Terminal โดยตรง

MCP endpoint บนเครื่องคือ `http://127.0.0.1:3210/api/code/browser/mcp` ใช้ Streamable HTTP และ Bearer token ส่วนตัวของเครื่อง สำหรับ client ภายนอกให้ตั้งค่า token ผ่าน environment ที่ client รองรับ ไม่ใส่ค่า token ลงใน repository สามารถใช้ `scripts/browser-mcp.mjs` กับ environment `AXERCISE_BROWSER_URL`, `AXERCISE_BROWSER_TOKEN` และ `AXERCISE_BROWSER_PROJECT` (UUID จาก project registry; ไม่บังคับ หากใช้โปรเจกต์ล่าสุด) ได้เช่นกัน

MCP ของ client เดิมที่ต่อเบราว์เซอร์อื่นจะยังเป็นคนละ Session การเปิดแผงนี้ไม่ได้เปลี่ยนเครื่องมือของ Chrome extension หรือ AI ทุกแอปบนเครื่อง ต้องใช้การเชื่อม `workspace_browser` ที่จัดเตรียมไว้จึงเห็นการทำงานในแผงเดียวกัน

## ข้อจำกัดและการแก้ปัญหา

- เว็บและ Browser ทำงานบนคอมนี้ ต้องเปิด Axercise และ dev server ค้างไว้ การรีเฟรชหรือซ่อนแผงไม่ปิด Browser แต่การ restart บริการจะปิดแท็บที่เปิดอยู่ คุกกี้ในโปรไฟล์ยังเก็บไว้
- เป็นการจำลองหน้าจอ Chromium ปรับขนาด viewport ได้ ไม่ใช่การทดสอบอุปกรณ์จริง ภาพและการโต้ตอบอาจช้ากว่าเปิดเว็บตรง โดยเฉพาะหน้า Animation หนัก
- รองรับการวางข้อความจากเครื่องเข้าเว็บ การคัดลอกจาก remote clipboard, เลือกไฟล์จาก native file picker, DevTools เต็มรูปแบบ และการแชร์หน้าจอ/กล้องของเครื่องยังไม่มี UI เฉพาะ ใช้เครื่องมือ Playwright สำหรับ upload, Console และ Network ได้
- ถ้า Browser ไม่พร้อม ให้ `axercise restart` ถ้าไม่พบ Chromium ให้รัน `npm run setup:browser` แล้วลองเปิดใหม่
- ระหว่างพัฒนา Workspace ด้วย `npm run dev` ให้เปิด `node bin/browser-service.mjs` แยกอีก Terminal บนเครื่องเดียวกัน ใช้ data directory เดียวกับเว็บ

อ้างอิง: [Playwright MCP](https://github.com/microsoft/playwright-mcp), [CDP session](https://playwright.dev/docs/api/class-cdpsession), [Codex MCP](https://developers.openai.com/codex/mcp/)
