# Harness LungWan — คู่มือฉบับเดียวจบ (สำหรับแปะ/ส่งต่อ)

> เว็บคอนโซลสำหรับสั่งงาน `pi` (AI coding agent) ที่รันอยู่ใน Docker container ของคุณ
> เอกสารนี้รวมทุกอย่างที่ระบบทำได้ วิธีใช้ ค่าคอนฟิก ข้อจำกัด และขั้นตอนอัปเดตไว้ในไฟล์เดียว
> (ณ วันที่เขียน: มีระบบ Chat, Knowledge, Policy, Usage/Cost report, Balance/Budget)

---

## สารบัญ

1. [ภาพรวม — ระบบนี้คืออะไร](#1-ภาพรวม--ระบบนี้คืออะไร)
2. [สถาปัตยกรรมและขอบเขตความปลอดภัย](#2-สถาปัตยกรรมและขอบเขตความปลอดภัย)
3. [ฟีเจอร์ที่มี](#3-ฟีเจอร์ที่มี)
4. [Knowledge — เอกสารให้ AI เรียนรู้](#4-knowledge--เอกสารให้-ai-เรียนรู้)
5. [Policy — กฎที่บังคับใช้กับ AI ที่กำลังรัน](#5-policy--กฎที่บังคับใช้กับ-ai-ที่กำลังรัน)
6. [Usage — token, ค่าใช้จ่าย, credit, งบ](#6-usage--token-ค่าใช้จ่าย-credit-งบ)
7. [AI Providers — คีย์และโมเดล](#7-ai-providers--คีย์และโมเดล)
8. [ติดตั้ง / อัปเดต / สำรองข้อมูล](#8-ติดตั้ง--อัปเดต--สำรองข้อมูล)
9. [ค่าคอนฟิกทั้งหมด](#9-ค่าคอนฟิกทั้งหมด)
10. [API ย่อ](#10-api-ย่อ)
11. [ไฟล์ที่เก็บที่ไหน](#11-ไฟล์ที่เก็บที่ไหน)
12. [ข้อจำกัดและความเสี่ยงที่ต้องรู้](#12-ข้อจำกัดและความเสี่ยงที่ต้องรู้)
13. [แก้ปัญหา (Troubleshooting)](#13-แก้ปัญหา-troubleshooting)
14. [ตัวอย่างที่ใช้บ่อย](#14-ตัวอย่างที่ใช้บ่อย)
15. [VPS, Workspaces, Preview, Auth, DinD](#15-vps-workspaces-preview-auth-dind)
16. [หมายเหตุสำหรับ AI/คนที่มารับงานต่อ](#16-หมายเหตุสำหรับ-aiคนที่มารับงานต่อ)

---

## 1. ภาพรวม — ระบบนี้คืออะไร

- ที่อยู่: `http://localhost:2001` (ผูกกับ 127.0.0.1 เท่านั้น)
- **หน้าจอเดียวคือแชท** — ไม่มี terminal, ไม่มี tmux ในฝั่ง UI
- AI ไม่ได้รันในตัว harness: แชทคือ `pi --mode rpc` ที่รัน **อยู่ใน container ของคุณ**
  (`docker exec`) ดังนั้น workspace, git, ไฟล์ และ environment ยังเป็นของ container เดิมทั้งหมด
- harness ทำหน้าที่: เป็นหน้าเว็บ + relay protocol + เก็บ config (คีย์ AI, knowledge, policy,
  usage log) — **ไม่มี binary ของ pi และไม่รันโมเดลเอง**

ลำดับการใช้งานโดยทั่วไป:

```
เพิ่ม provider + คีย์ (⚙) → Start all → เลือก container → คุยในแชท
      ↓                                  ↓
ตั้ง Knowledge (◫) / Policy (⚖)      ดู token/เงิน (▤)
สร้างโปรเจกต์ใหม่ (＋) → ให้ AI รัน dev server → ดูใน Preview (§15.4)
```

ปุ่มบน sidebar: `Start all` · `↻` (refresh) · `＋` Workspaces · `⚖` Policy · `◫` Knowledge ·
`▤` Usage · `⚙` Providers · `⏻` Logout (แสดงเมื่อเปิด auth)

---

## 2. สถาปัตยกรรมและขอบเขตความปลอดภัย

```
Browser ──▶ harness-web (Node + Hono, React)  :2001
                │  REST /api/*, WebSocket /api/chat/:target
                │  /api/ai/:provider/*  ←── pi ในคอนเทนเนอร์เรียกกลับมาที่นี่
                ▼
        docker-socket-proxy (จำกัดสิทธิ์) ──▶ Docker Engine
                │
                ▼
        target container (ai-sandbox, ...)  ← docker exec: pi --mode rpc
                workspace = bind mount เดิมของคุณ
```

**กติกาความปลอดภัยที่ระบบยึด (ห้ามผ่อนโดยไม่ตั้งใจ)**

| ข้อ | กติกา |
|---|---|
| G1 | container identity มาจาก `TARGET_CONTAINERS` เท่านั้น — ชื่อใน URL ที่ไม่อยู่ในลิสต์ได้ 403 ก่อนแตะ Docker |
| G2 | คำสั่ง `docker exec` สร้างจาก config ฝั่งเซิร์ฟเวอร์ มี argv คงที่ ไม่มีสตริงจาก request |
| G3 | path จาก request เป็น relative ต่อ workspace เท่านั้น และปฏิเสธ `..` |
| G4 | ไม่มี passthrough Docker API แบบ generic (สร้าง/ลบ container ทำไม่ได้) |
| G5 | `harness-web` ไม่ถือ Docker socket —คุยผ่าน proxy เท่านั้น |
| G6 | **คีย์ AI จริงไม่เคยเข้า target container** — container ได้ placeholder token + `baseUrl` ชี้มาที่ proxy |

ผลลัพธ์ที่สำคัญ: agent ใน container อ่านไฟล์/แก้โค้ดได้ตามที่ container อนุญาต แต่**อ่านคีย์จริงไม่ได้**
(ไม่มีใน env, ไฟล์, `/proc`, `ps` หรือ session log) และถ้าถูก prompt injection ก็ได้แค่ token หลอก

**ข้อยกเว้นเดียวของ G4** (เขียนไว้ชัดใน docs/SECURITY.md §2.5): ฟีเจอร์ Workspaces ให้ harness
เรียก `POST /containers/create` ได้ — แต่ proxy อนุญาตเฉพาะชื่อ `harness-ws-*` และ HostConfig
ถูกสร้างฝั่งเซิร์ฟเวอร์จาก template เท่านั้น (§15.2) · browser ยังไม่มีทางเรียก Docker API ตรง ๆ

---

## 3. ฟีเจอร์ที่มี

### 3.1 Chat (หน้าหลัก)

- เลือก container จาก sidebar → เปิดแชทใน pane (สูงสุด **4 panes**, มี split แนวตั้ง/แนวนอน)
- ข้อความสตรีมทีละ token, การเรียกเครื่องมือ (tool cards) แสดงพร้อม arguments/ผลลัพธ์,
  ปุ่มย่อ/ขยาย, ตัวนับ context
- **Model picker** ต่อ pane (ดึงจาก provider ที่ตั้งไว้)
- **แนบรูป**: paste (Ctrl+V) หรือลากไฟล์รูป → ส่งเป็น image block (ไม่ลงดิสก์)
  · จำกัด 4 รูป, 5 MB/รูป, รองรับ png/jpeg/webp/gif · โมเดลต้องรองรับรูป
- **แนบไฟล์/`@`-mention**: ปุ่ม 📎 อัปโหลดไฟล์เข้า container ที่ `/tmp/harness-uploads`
  แล้วแท็ก `@path` ในข้อความ (ไม่อยู่ใน workspace จึงไม่ไปกวน git status)
- **Extension dialogs**: ถ้า extension ถาม (confirm/select/input/editor) จะขึ้น modal ในเว็บ
  — ตอบแล้ว run เดินต่อ (RPC mode จะค้างจนตอบ)
- **Git panel**: branch, ahead/behind, จำนวนไฟล์ค้าง, 40 commits ล่าสุด,
  กด commit ดู `git show --stat` · ค้นหลาย repo ใน workspace ได้ (เลือก repo/branch ได้)
- แชทใช้ session `webchat` แบบ persistent → reload หน้า/รีสตาร์ท harness แล้วประวัติยังอยู่

### 3.2 Git guard (ต้องอนุมัติก่อนเขียน git)

extension ที่ติดตั้งใน container ดักทุก `tool_call` ที่เป็น git ที่เขียนข้อมูล
(`commit/push/reset/checkout/merge/rebase/...` หรือเขียนใน `.git/`) แล้วขึ้น modal ให้คุณอนุมัติ
· คำสั่งอ่าน (`status/log/diff/show/...`) ผ่านได้เลย · ไม่ตอบภายใน 120 วินาที = ปฏิเสธอัตโนมัติ
· ปิดได้ด้วย `GIT_GUARD=0`

### 3.3 Workspaces · Preview · Auth (สรุปสั้น)

| ความสามารถ | ทำอะไร | รายละเอียด |
|---|---|---|
| **＋ Workspaces** | สร้าง/ลบ container ของโปรเจกต์จากเว็บ (ชื่อ `harness-ws-<name>`) พร้อม volume และ sync ให้พร้อมคุยทันที | §15.2 |
| **Preview** | เปิด dev server ที่รันใน container ผ่านเบราว์เซอร์ โดยไม่ต้อง publish พอร์ต | §15.4 |
| **Auth** | `HARNESS_TOKEN` → login ครั้งเดียวได้ cookie ครอบ REST + WebSocket (ใช้เมื่อเปิด public) | §15.3 |
| **DinD jail** | container ที่มี Docker ของตัวเอง ให้ AI สร้าง/ทดสอบ container ได้ | §15.5 |

### 3.4 อื่น ๆ

- **Auto-provision**: ตอน boot จะสั่ง `start` container ที่อยู่ในลิสต์ถ้ายังไม่รัน
  (เฉพาะ start — การ *สร้าง* เป็นหน้าที่ของ **＋ Workspaces** §15.2) · ปิดด้วย `AUTO_PROVISION=0`
- **หลายคอนเทนเนอร์พร้อมกัน**: แต่ละ pane มี WebSocket + process ของตัวเอง
  (สอง pane ที่ container เดียวกันใช้ process ร่วมกัน)

---

## 4. Knowledge — เอกสารให้ AI เรียนรู้

เปิดด้วยปุ่ม **◫** · เก็บที่ `/data/knowledge.json` (0600)

### 4.1 สองวิธีที่เอกสารไปถึง AI

| โหมด | ไปอยู่ที่ | พฤติกรรม |
|---|---|---|
| `on-demand` (ค่าเริ่มต้น) | `<agent dir>/skills/kb-<id>/SKILL.md` | pi โฆษณาแค่ **ชื่อ + คำอธิบาย** แล้วโมเดลค่อยอ่านเนื้อหาเมื่อโจทย์ตรงกัน → **ไม่กิน context** |
| `always` | ช่วงที่ harness จัดการใน `<agent dir>/APPEND_SYSTEM.md` | เข้า system prompt **ทุกแชท** (กิน token ทุกครั้ง) |

`<agent dir>` = `~/.pi/agent` ใน container (หรือตาม `PI_CODING_AGENT_DIR`)

**คำอธิบาย (description) สำคัญ**: ใช้ตัดสินว่าเมื่อไรควรอ่าน เขียนทั้ง "ทำอะไร" และ "ใช้เมื่อไร"
เช่น `Use when writing or reviewing SQL reports` (เว้นว่าง = เอาบรรทัดแรกของเนื้อหา)

### 4.2 อัปโหลดไฟล์

- ปุ่ม **📎 อัปโหลด** หรือลากไฟล์มาวางในหน้าต่าง (หลายไฟล์ได้)
- รองรับ **ข้อความ/Markdown/โค้ด/คอนฟิก**: `.md .markdown .mdx .txt .rst .json .yaml .yml .toml .ini .csv .sql .ts .tsx .js .py .go .rb .php .java .cs .c .h .sh .html .css .xml ...`
- **ไม่รองรับไบนารี** (PDF/DOCX/รูป) → 415 ให้แปลงเป็น Markdown ก่อน
- จำกัด 4 MiB ต่อ request, เนื้อหาไม่เกิน 200,000 ตัวอักษร, **สูงสุด 64 เอกสาร**
- อัปโหลดชื่อไฟล์เดิมซ้ำ = **อัปเดตเอกสารเดิม** (ไม่สร้างซ้ำ)

Markdown ที่มี frontmatter จะตั้งค่าให้ตัวเองได้:

```markdown
---
title: Team coding rules
description: Use when writing or reviewing code in this repo
apply: on-demand        # หรือ always
require-read: true      # บังคับอ่านก่อน (เฉพาะ on-demand)
tags: backend, typescript
---
# Team rules
- strict TypeScript
```

### 4.3 บังคับอ่านก่อนลงมือทำ (read-first)

เปิดสวิตช์ **"บังคับอ่านก่อนลงมือทำ"** บนเอกสาร `on-demand` แล้ว harness จะติดตั้ง extension
`harness-knowledge-guard.js` เพิ่ม:

- บล็อก `bash`, `write`, `edit`, `powershell` **จนกว่า agent จะอ่านไฟล์นั้นจริง**
  (`read`/`grep`/`find`/`ls` ไม่บล็อก จึงยังหาทางไปอ่านได้)
- นับว่าอ่านแล้วทั้ง `read` tool และ `cat` ผ่าน bash
- ก่อนทุกเทิร์นจะ inject reminder เงียบ ๆ บอกไฟล์ที่ยังไม่ได้อ่าน
- หลัง compaction มีผลบังคับอ่านใหม่ (context เดิมถูกเขียนทับ)
- ไฟล์ที่หายไปแล้วถูกเพิกเฉย → ไม่มีทางทำให้ session ค้างถาวร
- ปิดทั้งระบบได้ด้วย `KNOWLEDGE_GUARD=0`

### 4.4 เมื่อไร system prompt ของ container เปลี่ยน

การ **save/ลบ** เอกสาร → เขียนไฟล์ + **restart chat process** (ประวัติไม่หาย เพราะใช้
`--session-id webchat`) · pi อ่าน skill และ `APPEND_SYSTEM.md` ตอน start เท่านั้น
· ถ้า container ล่มตอน save ให้กด **Sync** ในหน้าต่าง Knowledge

---

## 5. Policy — กฎที่บังคับใช้กับ AI ที่กำลังรัน

เปิดด้วยปุ่ม **⚖** · เก็บที่ `/data/policy.json` (0600)

### 5.1 ต่างจาก Knowledge อย่างไร

| | Policy | Knowledge |
|---|---|---|
| รูปแบบ | กฎสั้น ๆ ที่ต้องตามทุกครั้ง | เอกสารที่ AI อ่านเมื่อจำเป็น |
| เข้าโมเดล | ฉีดเข้า system prompt **ทุกเทิร์น** | skill (on-demand) หรือ APPEND_SYSTEM (always) |
| แก้แล้วมีผล | **ข้อความถัดไป ไม่ต้อง restart** | ตอน save (restart ให้) |
| ใช้กับ | "ห้ามลบไฟล์โดยไม่ถาม", "ตอบเป็นภาษาไทย", "รัน test ก่อน commit" | style guide, architecture, checklist ยาว |

### 5.2 กลไก live

```
บันทึกใน ⚖ → /data/policy.json → <agent dir>/harness-policy.md
                                        │ อ่านทุกเทิร์น (mtime cache)
                          pi ที่รันอยู่ ─┘  → systemPromptOptions.sections.operator_policy
```

- ใช้ **prompt section** ซึ่ง pi จะ diff กับที่ส่งไปแล้ว → policy ไม่เปลี่ยน = ไม่มี cache miss
  · แก้ = เสียแค่ 1 cache miss
- **restart เกิดเฉพาะ**: เปิดกฎแรก (0→1) หรือลบ/ปิดกฎสุดท้าย (1→0) เพราะต้องโหลด/ถอด extension
  — หน้าต่างบันทึกจะบอกว่าเกิดหรือไม่
- pi รุ่นเก่าที่ไม่มี `systemPromptOptions` → fallback ต่อท้าย `<operator_policy>` ใน prompt

### 5.3 ข้อจำกัด

- สูงสุด **32 กฎ**, กฎละไม่เกิน **20,000 ตัวอักษร** (เพราะถูกจ่าย token ทุกครั้ง)
- เขียนสั้น เป็นคำสั่งที่ตรวจสอบได้ (imperative) และหนึ่งเรื่องต่อหนึ่งกฎ เพื่อเปิด/ปิดแยกกัน
- เรื่องยาว → ใช้ Knowledge แทน

---

## 6. Usage — token, ค่าใช้จ่าย, credit, งบ

เปิดด้วยปุ่ม **▤** · log ที่ `/data/usage.jsonl` (0600, metadata เท่านั้น)

### 6.1 ตัวเลข token มาจากไหน

จาก **`usage` ที่ provider ส่งกลับมาใน response** — ทุก call ของทุก container วิ่งผ่าน
`/api/ai/:provider/*` อยู่แล้ว harness จึงอ่านค่านั้นระหว่างทาง (tee stream) โดยไม่แก้ไบต์ที่ส่งให้ browser

| Protocol | ที่มี `usage` | harness ทำอะไร |
|---|---|---|
| OpenAI-compatible, stream | chunk สุดท้าย | เติม `stream_options.include_usage: true` ให้ (ถ้าไม่เติม streaming จะไม่มี usage เลย) |
| OpenAI-compatible, non-stream | `body.usage` | อ่าน |
| Anthropic, stream | `message_start` + `message_delta` | รวมสอง frame |
| Anthropic, non-stream | `body.usage` | อ่าน |

**รองรับทุก vendor ที่พูด 2 protocol นี้** (OpenAI, DeepSeek, Groq, Together, Mistral, xAI,
OpenRouter, vLLM, Ollama, Anthropic และ gateway อื่น) — เพิ่ม provider ใหม่ = งาน UI ไม่ใช่โค้ด
· ถ้า gateway ไม่รับ `stream_options` → ปิดสวิตช์ **"ขอ token usage ตอน stream"** ที่ provider นั้น
(หรือ `AI_STREAM_USAGE=0` ทั้งระบบ)

**ไม่เสีย credit เพิ่ม**: การอ่าน usage และการอัปเดตราคาเป็นการเรียก metadata ฟรี
(OpenRouter `/api/v1/models` เป็น public ไม่ต้องมีคีย์) — สิ่งที่เสีย credit คือ model call ปกติเท่านั้น

### 6.2 ค่าใช้จ่าย (ประมาณการ)

```
usd = input×ราคา_input + cacheRead×ราคา_cacheRead + cacheWrite×ราคา_cacheWrite + output×ราคา_output
      (USD ต่อ 1M token)
```

ลำดับการหาราคา:
1. **ราคาที่กรอกเองต่อ model** (⚙ → provider → *ราคา (USD ต่อ 1M token)*)
2. id ตรงกับ catalogue ของ OpenRouter
3. ชื่อเดียวกันต่างสำนวน (`.`/`_` = `-`, ตัด `-latest`, รับ date/build tail เช่น `-001`, `-2411`, `-2024-08-06`) โดยเลือก vendor ตาม baseUrl
4. **ไม่มีราคา → `usd: null`** และขึ้นในรายการ "ยังไม่มีราคา" — **ไม่ใช่ $0**

หมายเหตุ:
- ราคูกบันทึก ณ ตอนเขียน entry → เปลี่ยน catalogue ทีหลังไม่ย้อนไปแก้ประวัติ
- ถ้าไม่มีราคา cache จะใช้ราคา input แทน (ไม่ให้ cached call ออกมา "ฟรี")
- ตัวจับคู่ระวังเป็นพิเศษ: `gpt-4` ไม่เอาราคา `gpt-4o`, `-4` กับ `-6` ถือคนละรุ่น
- ราคาที่resolve ได้จะถูกส่งลง `models.json` เป็น `cost` ให้ pi โชว์ต้นทุนตรงกัน
  (ปิดได้ด้วย `PI_MODELS_COST=0` ถ้า pi ใน container เก่าเกินไป)

### 6.3 Credit คงเหลือ (balance)

| Provider | endpoint | ได้อะไร |
|---|---|---|
| OpenRouter | `/api/v1/credits` + `/api/v1/key` | เครดิตคงเหลือระดับบัญชี + usage/limit ของ key |
| DeepSeek | `/user/balance` | ยอดคงเหลือตามสกุลเงิน (CNY) |
| OpenAI / Anthropic (API key ธรรมดา) | — | ไม่มี endpoint → แสดง "ใช้ยอดประมาณการ" |

- ใช้คีย์ที่ proxy ถืออยู่แล้ว ไม่ต้องกรอกซ้ำ และไม่ส่งคีย์กลับ browser
- **ฟรี** (metadata call) + cache 15 นาที (`BALANCE_TTL_MS`), กด **↻ ตรวจยอด** เพื่อบังคับเช็ค
- **ไม่เอาเงินต่างสกุลมาบวกกัน** (USD กับ CNY แยกบรรทัด)
- OpenRouter `/credits` เป็นยอดระดับบัญชี (รวม client อื่น) — ยอดเฉพาะคีย์ดูที่ `used/limit`

### 6.4 งบ (budget)

- ตั้ง **ต่อวัน / ต่อเดือน** (USD) ในหน้า ▤ → เก็บที่ `/data/usage-budget.json`
- แถบ progress เตือนที่ **80%** แดงที่ **100%** + banner บนสุด (ตัวที่แย่กว่าระหว่างวัน/เดือนชนะ)
- นับเฉพาะรายการที่รู้ราคา (ถ้าราคาขาด ต้องใส่ราคาก่อน ไม่งั้นงบจะดูเหมือนยังไม่ถูกใช้)
- เว้นว่าง/`0` = ไม่จำกัด

### 6.5 หน้าจอและข้อมูล

- การ์ด: วันนี้ / 7 วัน / N วัน (requests, errors, token, USD)
- กราฟแท่งรายวัน (USD ถ้ามีราคา ไม่งั้นเป็น token)
- ตารางแยกตาม **model** และตาม **container**
- **CSV** ดาวน์โหลดรายวัน (day, requests, errors, tokens, usd, จำนวนรายการที่ไม่มีราคา)
- Retention: `USAGE_RETENTION_DAYS` (180 วัน) + `USAGE_MAX_BYTES` (50 MB) — prune ตอน boot
- ตัดวันตาม `USAGE_TZ` (default `Asia/Bangkok`)

### 6.6 สิ่งที่ไม่ถูกนับ

| กรณี | ผล |
|---|---|
| ใช้คีย์นอก harness | ไม่เห็น (นับเฉพาะที่ผ่าน proxy) |
| provider ไม่ส่ง `usage` | entry มี `usageKnown:false` — ไม่แสดงว่า "ฟรี" |
| client ตัดกลาง stream | มักไม่มี frame usage จึงไม่มี entry |
| pi auto-retry | นับแยกทุก attempt (ตรงกับที่ถูกเรียกเก็บเงิน) |
| error 4xx/5xx | นับเป็น `errors` |

---

## 7. AI Providers — คีย์และโมเดล

เปิดด้วยปุ่ม **⚙**

- เพิ่มได้หลายเจ้า: `id` (slug), `ชื่อที่แสดง`, `baseUrl`, `API key`, ชนิด API
  (`openai-completions` = ส่วนใหญ่ / `anthropic-messages`)
- **Test & ดึง model** เรียก `/models` ผ่าน harness (คีย์อยู่ฝั่งเซิร์ฟเวอร์) แล้วเติมรายการโมเดล
- ตั้งต่อ provider: `context window`, `max output`, รองรับรูปภาพ, เปิด/ปิด,
  **ราคา (USD/1M)** ต่อ model, **ขอ token usage ตอน stream**
- คีย์: เขียนได้แต่**อ่านกลับไม่ได้** (แสดงแค่ `sk-a…f2a`) · เว้นว่างตอนแก้ = ใช้ค่าเดิม
- เก็บที่ `/data/providers.json` (0600) · container ได้ **placeholder token** เท่านั้น
- เมื่อบันทึก: republish `models.json` ให้ทุก container + restart chat process

---

## 8. ติดตั้ง / อัปเดต / สำรองข้อมูล

### 8.1 ครั้งแรก

```bash
cp .env.example .env
# แก้ TARGET_CONTAINERS=container1,container2
docker compose up -d --build
open http://localhost:2001
```

### 8.2 อัปเดตเวอร์ชัน

```bash
git pull                      # หรือ commit/วางไฟล์ชุดใหม่
docker compose up -d --build  # rebuild + recreate (อย่าใช้ restart)
docker compose ps
curl -s localhost:2001/api/health
```

แล้วกด **Start all** 1 ครั้ง → republish `models.json` (+ ราคา) + Knowledge + Policy

> `docker compose restart` ไม่พอ — จะใช้ image/env เก่า

**ไม่ต้อง rebuild container เป้าหมาย**: ทุกอย่างที่ harness เพิ่มเข้าไปเป็นไฟล์ที่เขียนตอน runtime
(`models.json`, `skills/kb-*`, `APPEND_SYSTEM.md`, `harness-policy.md`, `extensions/harness-*.js`)

### 8.3 เช็คหลังอัปเดต

1. `/api/health` → `docker.reachable: true`
2. **Start all** → log ขึ้น `models.json …`, `knowledge …`, `policy …`
3. ส่งข้อความ 1 ครั้ง → **▤ Usage** มี requests/tokens > 0
4. **↻ ราคา** → models > 0, มีตัวเลข USD
5. **◫** เพิ่มเอกสาร → กด Sync ผ่าน · **⚖** เพิ่มกฎ → ส่งข้อความแล้วทำตาม
   · **＋** สร้าง workspace → เข้าแชทได้ · **Preview** เปิด dev server ได้
   · ถ้าตั้ง `HARNESS_TOKEN` → เจอหน้า login และ API ตอบ 401 เมื่อไม่มี cookie
6. ใน container: `docker exec <c> ls ~/.pi/agent/skills` และ
   `docker exec <c> cat ~/.pi/agent/harness-policy.md`

### 8.4 สำรอง / กู้คืน

```bash
# สำรอง
docker run --rm -v harness-lungwan_harness-data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/harness-data-$(date +%F).tgz -C /data .
# กู้คืน (หยุด stack ก่อน) แล้วใช้ xzf
```

ถ้า UI ฟ้องว่าเขียน `/data` ไม่ได้ (volume เก่าเป็นของ root):

```bash
docker compose exec -u 0 harness-web chown -R 1001:1001 /data
```

### 8.5 Rollback

```bash
git checkout <sha-ก่อนหน้า> && docker compose up -d --build
```

`/data` ไม่ถูกแตะ (ไฟล์ของเวอร์ชันใหม่จะถูกมองข้าม)

---

## 9. ค่าคอนฟิกทั้งหมด

ตั้งใน `.env` (compose อ่านเป็นตัวแปร) — ทุกตัวมี default ใน `compose.yaml`

| ตัวแปร | Default | หน้าที่ |
|---|---|---|
| `PORT` | `2001` | พอร์ตที่ harness ฟัง (compose ผูกเป็น 127.0.0.1) |
| `TARGET_CONTAINERS` | `ai-sandbox` | allowlist ของ container (แหล่งเดียวของ identity) |
| `AUTO_PROVISION` | `1` | `start` container ที่ยังไม่รันตอน boot (`0` = ไม่แตะ) |
| `CHAT_PI_ARGS` | `--mode rpc --session-id webchat` | argv ของ chat process |
| `PI_BIN` | `pi` | executable ใน container |
| `CHAT_IDLE_MS` | `900000` | ทิ้ง process ที่ไม่มีคนดูหลังเวลานี้ |
| `GIT_GUARD` | `1` | ติดตั้ง git-approval extension |
| `GIT_SCAN_DEPTH` | `3` | ความลึกที่หา repo ให้ git panel |
| `PROVIDERS_FILE` | `/data/providers.json` | คีย์ + token หลอก (0600) |
| `AI_PROXY_BASE_URL` | `http://harness-web:2001` | URL ที่ container ใช้เรียก proxy |
| `KNOWLEDGE_FILE` | `/data/knowledge.json` | เอกสาร knowledge |
| `KNOWLEDGE_GUARD` | `1` | ติดตั้ง guard บังคับอ่านก่อน |
| `POLICY_FILE` | `/data/policy.json` | กฎ live policy |
| `USAGE_FILE` | `/data/usage.jsonl` | log token ต่อ call |
| `USAGE_RETENTION_DAYS` | `180` | อายุของ log |
| `USAGE_MAX_BYTES` | `52428800` | ขนาดสูงสุดของ log |
| `USAGE_TZ` | `Asia/Bangkok` | เส้นแบ่งวันของ report/งบ |
| `AI_STREAM_USAGE` | `1` | เติม `include_usage` ให้ streaming |
| `PRICING_FILE` | `/data/pricing.json` | cache แคตตาล็อกราคา |
| `PRICING_SOURCE` | OpenRouter `/api/v1/models` | แหล่งราคา (public, ฟรี) |
| `PRICING_TTL_MS` | `86400000` | อายุ cache ราคา (24 ชม.) |
| `BALANCE_TTL_MS` | `900000` | cache การเช็คยอดคงเหลือ |
| `BUDGET_FILE` | `/data/usage-budget.json` | งบรายวัน/เดือน |
| `PI_MODELS_COST` | `1` | ส่ง `cost` ลง `models.json` (`0` = ไม่ส่ง) |
| `WORKSPACES_FILE` | `/data/workspaces.json` | registry ของ workspace ที่เว็บสร้าง |
| `WORKSPACE_IMAGE` | `ai-sandbox:latest` | image ของ template `default` (ต้องมี pi + git) |
| `WORKSPACE_TEMPLATES` | *(ว่าง)* | JSON array ของ template เพิ่มเติม |
| `WORKSPACE_NETWORK` | `harness-net` | network ที่ workspace ต่อ (เพื่อเรียก AI proxy) |
| `HARNESS_TOKEN` | *(ว่าง)* | เปิด auth; ว่าง = ไม่มี auth (ใช้ tunnel/tailnet) |
| `HARNESS_SESSION_TTL_MS` | `604800000` | อายุ session cookie (7 วัน) |
| `PREVIEW` | `1` | `0` = ปิด preview ทั้งหมด |
| `PREVIEW_DOMAIN` | `localhost` | suffix ของ Host-mode preview |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |
| `DOCKER_HOST` | compose ตั้งเป็น `tcp://docker-proxy:2375` | ห้ามชี้ไป unix socket |

---

## 10. API ย่อ

Base `http://localhost:2001` · JSON ทั้งหมด · error รูปแบบ
`{ "error": { "code": "...", "message": "..." } }`

| Endpoint | ทำอะไร |
|---|---|
| `GET /api/health` | Docker reachable? |
| `GET /api/targets` | container ในลิสต์ + สถานะ |
| `POST /api/provision` | start container + republish models/knowledge/policy |
| `GET /api/chat/config` | แสดง argv ของ chat process ที่จะรัน (ให้ UI แสดง) |
| `WS /api/chat/:target` | แชท (JSON records ต่อบรรทัด) |
| `GET/PUT/DELETE /api/providers[/:id]` | provider config (คีย์ถูก mask) |
| `POST /api/providers/test` | ทดสอบคีย์ + ดึง `/models` |
| `GET /api/files/:target?path=` | browse workspace |
| `POST /api/files/:target?name=` | อัปโหลดไฟล์เข้า `/tmp/harness-uploads` (≤16 MiB) |
| `GET /api/git/:target?...` | git log/status/branches (อ่านอย่างเดียว) |
| `GET /api/knowledge`, `PUT`, `DELETE /:id`, `POST /upload`, `POST /sync` | Knowledge |
| `GET /api/policy`, `PUT`, `DELETE /:id`, `POST /sync` | Policy |
| `GET /api/usage?days=30` | report + budget status |
| `GET /api/usage/balance?refresh=1` | ยอดคงเหลือ |
| `PUT /api/usage/budget` | ตั้งงบ `{ dailyUsd, monthlyUsd }` |
| `POST /api/usage/pricing/refresh` | ดึงราคาใหม่ |
| `GET/POST /api/workspaces`, `DELETE /:name?purge=1`, `POST /:name/start|stop` | สร้าง/จัดการ workspace |
| `GET /api/auth/me`, `POST /api/auth/login`, `POST /api/auth/logout` | session (cookie) เมื่อเปิด `HARNESS_TOKEN` |
| `GET /preview/:container/:port/*` หรือ Host `<container>-<port>.localhost:2001` | preview dev server ใน container |
| `ALL /api/ai/:providerId/*` | AI proxy (ต้องมี placeholder token ของ target) |

**เมื่อเปิด `HARNESS_TOKEN`**: ทุก endpoint ข้างบนต้องมี session cookie หรือ
`Authorization: Bearer <HARNESS_TOKEN>` — ยกเว้น `/api/health`, `/api/auth/*`,
`/api/ai/*` (ใช้ placeholder token ของตัวเอง) และ SPA shell (`/`, `/assets/*`)

---

## 11. ไฟล์ที่เก็บที่ไหน

### ใน harness (`/data` volume)

```
/data/providers.json       คีย์ AI + placeholder token   (0600) ← ความลับ
/data/knowledge.json       เอกสาร knowledge
/data/policy.json          กฎ live policy
/data/usage.jsonl          log token ต่อ call (metadata)
/data/pricing.json         cache ราคา
/data/usage-budget.json    งบรายวัน/เดือน
/data/workspaces.json      registry ของ container ที่เว็บสร้าง
```

### ทรัพยากร Docker ที่ระบบสร้างเอง

```
harness-ws-<name>          container ของ workspace (ไม่ privileged, cap drop ALL, มี memory/cpu/pids cap)
harness-ws-<name>-data     named volume ของ workspace → mount ที่ /workspace
ai-dind                    (ถ้าใช้ compose.sandbox.yaml) กรง DinD ของ AI
```

### ใน target container (`~/.pi/agent`)

```
models.json                        provider + ราคา (placeholder token)
skills/kb-<id>/SKILL.md            knowledge แบบ on-demand
APPEND_SYSTEM.md                   knowledge แบบ always (ช่วงที่ harness จัดการ)
harness-policy.md                  กฎ policy (อ่านทุกเทิร์น)
harness-knowledge-guard.json       รายการเอกสารที่บังคับอ่าน
.harness-knowledge.json            manifest ของ skill ที่ harness เป็นเจ้าของ
extensions/harness-git-guard.js    อนุมัติ git
extensions/harness-knowledge-guard.js  บังคับอ่านก่อน
extensions/harness-policy.js       ฉีด policy ทุกเทิร์น
```

ไฟล์ที่ผู้ใช้เป็นเจ้าของ (skill อื่น, `APPEND_SYSTEM.md` นอก marker) **ไม่ถูกแตะ**

---

## 12. ข้อจำกัดและความเสี่ยงที่ต้องรู้

1. **คนเดียว/localhost** — ไม่มีระบบ auth หรือ multi-user (ผูก 127.0.0.1)
2. **ตัวเลขเงินเป็นประมาณการ** ไม่ใช่ใบแจ้งหนี้: ยังไม่รวมส่วนลด off-peak, free tier/promo,
   markup ของ gateway, batch discount, ภาษี/เรตแลกเปลี่ยน
3. **ยอดคงเหลือมีแค่บางเจ้า** (OpenRouter, DeepSeek) — OpenAI/Anthropic ไม่มีให้ดึง
4. **usage จะไม่ครบ** ถ้ามีการใช้คีย์นอก harness หรือ provider ไม่ส่ง usage
5. **Knowledge/Policy คือคำสั่งต่อโมเดล** — อย่าแปะข้อความจากแหล่งที่ไม่เชื่อถือ (prompt injection)
6. **read-first guard บล็อก bash ทั้งหมด** จนกว่าจะอ่านครบ — ถ้าโมเดลดื้อจะดูเหมือนค้าง
   (reason บอก path ไว้; ปิดสวิตช์/ปิดเอกสารแล้ว sync ก็ปลด)
7. **git guard เห็นแค่คำสั่งตรง** — สคริปต์ที่ไปเรียก git ข้างในไม่ถูกดัก
8. **restart chat** เมื่อแก้ Knowledge/Provider — ประวัติอยู่ แต่ process เริ่มใหม่
9. **pi ใน container ต้องรองรับฟีเจอร์ที่ใช้**: `cost` (`PI_MODELS_COST=0` ถ้าไม่),
   `systemPromptOptions` (policy fallback ให้ถ้าไม่มี)
10. **Workspaces = harness มีสิทธิ์สร้าง container**: proxy อนุญาต create/delete/start/stop
    เฉพาะชื่อ `harness-ws-*` แต่ proxy อ่าน body ไม่ได้ → harness ที่ถูกยึดยังสร้าง privileged ได้
    ⇒ ใช้บน VPS ที่ทิ้งได้ + คีย์ที่มี spend limit (ดู §15.2, docs/SECURITY.md §2.5)
11. **Preview (path mode)**: ไม่ rewrite CSS `url(/)` หรือ URL ที่ JS สร้างเอง และไม่ผ่าน WebSocket
    → แอปที่พึ่ง HMR/absolute path ให้ใช้ Host mode · Host mode ต้องเป็น console แบบ `http`
12. **Auth เป็น token เดียว**: ไม่มี user/role, ไม่มี rate limit ในตัว (ใส่ที่ reverse proxy),
    และต้องมี TLS — token หลุด = คุมทั้งคอนโซล
13. **ต้องมีเน็ตออกจาก harness** ถึง `openrouter.ai` (ราคา) และ `api.deepseek.com` (ยอดคงเหลือ)
    — ถ้าบล็อก แค่ไม่มีราคา/ยอด อย่างอื่นทำงานปกติ

---

## 13. แก้ปัญหา (Troubleshooting)

| อาการ | สาเหตุ/แก้ |
|---|---|
| การ์ด container ไม่ขึ้น | `TARGET_CONTAINERS` ผิด/ว่าง · `/api/health` ดู Docker |
| เปิดแชทแล้วขึ้น "เชื่อมต่อ pi ไม่ได้" | container ไม่รัน, ไม่มี `pi` ใน container (`PI_BIN`), หรือ `CHAT_PI_ARGS` ผิด |
| แชทเงียบ/ไม่ตอบ | ดู `/api/providers` ว่ามี provider+model ไหม; ทดสอบคีย์ด้วย **Test** |
| token ในรายงานเป็น 0 | provider ไม่ส่ง usage → เปิด "ขอ token usage ตอน stream" |
| USD ขึ้น "—" | ไม่มีราคา → **↻ ราคา** หรือกรอกราคาเองที่ ⚙ |
| ตัวเลขเงินหายหลังรีสตาร์ท | `/data` ไม่ใช่ volume ที่เขียนได้ (ดู banner ในหน้า ▤) |
| Knowledge ไม่มีผล | เปิด/โหมดถูกไหม (always vs on-demand) · container ล่มตอน save → กด **Sync** |
| Policy ไม่มีผล | กฎเปิดอยู่ไหม · ครั้งแรกที่เปิดต้อง restart (กล่องข้อความบอก) · `cat ~/.pi/agent/harness-policy.md` |
| agent ถูกบล็อกซ้ำ ๆ | มีเอกสาร read-first ที่ยังไม่ได้อ่าน (reason บอก path) |
| build ช้า/พังข้ามเครื่อง | ต้องมี `.dockerignore` (มีแล้ว) — อย่าให้ `node_modules` โฮสต์เข้า image |
| หลังอัปเดตแล้ว env ไม่เปลี่ยน | ใช้ `restart` → ต้อง `up -d` (recreate) |
| สร้าง workspace ไม่ได้ (403/500) | proxy ยังไม่ถูก rebuild (`--build`), ชื่อไม่ผ่านกฎ, หรือ image ใน `WORKSPACE_IMAGE` ไม่มีอยู่ |
| `409 CONTAINER_EXISTS` | มี container ชื่อ `harness-ws-<name>` ค้างอยู่ → ลบก่อน (เว็บแสดงเฉพาะที่อยู่ใน registry) |
| Preview 502 `is not running` / `ECONNREFUSED` | workspace ไม่ได้รัน หรือแอป bind `127.0.0.1` (ต้อง `0.0.0.0`) หรือพอร์ตผิด |
| Preview หน้าเปล่า/asset 404 | path mode + absolute path → เปลี่ยนไป Host mode |
| Preview 403 `PREVIEW_HOST_AUTH` | เปิด `HARNESS_TOKEN` อยู่ → ใช้ path mode |
| login แล้วกลับมาหน้า login ซ้ำ | cookie ถูกบล็อก/ไม่ถูกส่ง — ต้องมี `X-Forwarded-Proto: https` ที่ proxy และไม่ใช่โหมดไม่เก็บ cookie |
| Chat หลุดด้วย 4401 | session หมดอายุ หรือใช้ Bearer ในเบราว์เซอร์ (socket ต้องใช้ cookie) → login ใหม่ |

---

## 14. ตัวอย่างที่ใช้บ่อย

### 14.1 Knowledge: กติกาทีม (on-demand)

```markdown
---
description: Use when writing or reviewing code in this repository
apply: on-demand
tags: team, typescript
---
# Team coding rules

- TypeScript strict, ห้ามใช้ `any` โดยไม่จำเป็น
- ทุกฟังก์ชันที่แตะเงินใช้ integer satang
- ก่อน commit: `npm test` ต้องผ่าน
```

### 14.2 Knowledge: กฎสั้นที่ต้องตามทุกครั้ง (always)

```markdown
---
description: Money and time conventions
apply: always
---
- จำนวนเงินทั้งหมดเป็น integer satang (ไม่ใช้ float)
- เวลาเก็บเป็น UTC, แสดงผลตาม timezone ผู้ใช้
```

### 14.3 Knowledge: บังคับอ่านก่อนแก้อะไร (read-first)

```markdown
---
description: Architecture rules that must be read before any change
apply: on-demand
require-read: true
---
# Architecture

- ชั้น `api/` ห้าม import จาก `db/` ตรง ๆ ให้ผ่าน `service/`
- ห้ามเพิ่ม dependency ใหม่โดยไม่บันทึกเหตุผลใน `docs/adr/`
```

### 14.4 Policy: กฎความปลอดภัย (live)

```markdown
- ก่อนลบหรือเขียนทับไฟล์ใด ๆ ให้ถามผู้ใช้ก่อนเสมอ
- ห้ามรัน `git push --force` หรือ `git reset --hard`
- ก่อน commit ให้รัน test และรายงานผล
```

### 14.5 สร้าง workspace + preview ผ่าน API

```bash
# (ถ้าเปิด auth) เอา cookie มาก่อน
curl -c jar -X POST localhost:2001/api/auth/login \
  -H 'content-type: application/json' -d '{"token":"<HARNESS_TOKEN>"}'

# สร้าง workspace
curl -b jar -X POST localhost:2001/api/workspaces \
  -H 'content-type: application/json' -d '{"name":"demo","template":"default"}'

# ให้ AI รัน dev server ใน workspace:  npm run dev -- --host 0.0.0.0 --port 3000
# เปิด preview (path mode ใช้ได้ทุกที่)
open http://localhost:2001/preview/harness-ws-demo/3000/

# ลบ (เก็บข้อมูล) / ลบทั้งหมด
curl -b jar -X DELETE localhost:2001/api/workspaces/demo
curl -b jar -X DELETE 'localhost:2001/api/workspaces/demo?purge=1'
```

### 14.6 ตั้งราคาเองสำหรับโมเดลที่ไม่มีในแคตตาล็อก

⚙ → เลือก provider → เปิด *"ราคา (USD ต่อ 1M token)"* → ใส่ `in` / `out`
(และ `cache r` / `cache w` ถ้ามี) แล้วบันทึก → หน้า ▤ จะคิดเงินให้ทันที

---

## 15. VPS, Workspaces, Preview, Auth, DinD

### 15.1 รันบน VPS

```bash
docker compose -f compose.yaml -f compose.vps.yaml up -d --build
```
`compose.vps.yaml` ไม่เปลี่ยนฟังก์ชัน แต่ทำให้อยู่บนเซิร์ฟเวอร์ได้ปลอดภัย:
พอร์ตยังผูก `127.0.0.1` เท่านั้น (เข้าได้ทาง SSH tunnel), หมุน log, และจำกัด
memory/CPU/pids ของแต่ละ service

**เข้าถึง (เลือกอย่างเดียว)**

| วิธี | เหมาะกับ |
|---|---|
| `ssh -N -L 2001:127.0.0.1:2001 deploy@vps` | ใช้จาก laptop — ปลอดภัยสุด ไม่ต้องมี auth ในแอป |
| Tailscale + `tailscale serve --bg 2001` | ใช้จากมือถือ/หลายเครื่อง |
| เปิด public | ต้องมี TLS reverse proxy **+ `HARNESS_TOKEN`** (§15.3) — ถ้าไม่มี token ห้ามเปิด |

หมายเหตุ: Docker แทรก iptables ก่อน ufw → `ufw deny 2001` ไม่กันถ้า publish
`0.0.0.0`; ตัวควบคุมจริงคือ bind 127.0.0.1

### 15.2 สร้าง container ใหม่จากเว็บ (Workspaces)

ปุ่ม **＋** → ตั้งชื่อ + เลือก template → ได้ container `harness-ws-<name>` พร้อม volume
`/workspace` ของตัวเอง และเข้าแชทได้ทันที

- image มาจาก template ฝั่งเซิร์ฟเวอร์ (`WORKSPACE_IMAGE` / `WORKSPACE_TEMPLATES`) — ไม่รับจาก browser
- proxy อนุญาต create/delete/start/stop **เฉพาะชื่อ `harness-ws-*`** (แทรกก่อน method gate
  เพื่อให้ DELETE ผ่านได้) นอกนั้น deny เหมือนเดิม
- ข้อจำกัดที่ต้องยอมรับ: proxy อ่าน body ไม่ได้ → harness ที่ถูกยึดยังสร้าง privileged container ได้
  จึงเหมาะกับ VPS ที่ทิ้งได้ + คีย์ที่มี spend limit

### 15.3 ถ้าจะเปิดให้เข้าจากอินเทอร์เน็ต (Auth)

ค่าเริ่มต้น **ไม่มี auth** — ปลอดภัยเพราะพอร์ตผูก 127.0.0.1 + เข้าทาง SSH tunnel/Tailscale
ถ้าจะเปิด public จริง ๆ ต้องมี TLS reverse proxy + ตั้ง `HARNESS_TOKEN`:

```bash
openssl rand -base64 32     # ใส่ใน .env
```

- login ครั้งเดียว → ได้ cookie `HttpOnly` (HMAC, อายุ 7 วัน) ใช้ได้ทั้ง REST และ WebSocket
- สคริปต์ใช้ `Authorization: Bearer <token>` ได้
- `/api/health` และ `/api/ai/*` (ที่ใช้ placeholder token ของ container) ไม่ต้องใช้ session
- **preview Host mode ใช้ไม่ได้ตอนเปิด auth** (cookie ข้ามซับโดเมนไม่ได้) → ใช้ Path mode

### 15.4 ดูเว็บที่ AI รัน (Preview)

ไม่ต้อง publish พอร์ต — harness proxy ไปที่ IP ของ container เอง มี 2 ทาง:

| โหมด | URL | เหมาะกับ |
|---|---|---|
| **Host** (แนะนำ) | `http://<container>-<port>.localhost:2001/` | ผ่าน SSH tunnel · ไม่ rewrite อะไร → absolute path, cookie, websocket/HMR ทำงานครบ |
| **Path** | `http://<console>/preview/<container>/<port>/` | ผ่าน Tailscale/public · rewrite HTML ให้ แต่ websocket ไม่ผ่าน |

เงื่อนไขฝั่งแอป: bind `0.0.0.0` (ไม่ใช่ 127.0.0.1) และรู้พอร์ต · ปิดทั้งฟีเจอร์ด้วย `PREVIEW=0`
· target ต้องอยู่ใน allowlist และ proxy จะต่อได้เฉพาะ IP ของ container นั้น (ไม่เป็น SSRF proxy)

### 15.5 ให้ AI มี Docker ของตัวเอง (DinD)

```bash
docker compose -f compose.sandbox.yaml up -d      # container "ai-dind"
# .env: TARGET_CONTAINERS=ai-dind
```

- AI ได้ daemon ของตัวเอง → `docker run/build/compose` ได้เต็ม แต่ `"/"` ของมัน
  คือ rootfs ของกรง ไม่ใช่ของ host
- **privileged DinD กันอุบัติเหตุ ไม่กันปรปักษ์** — เหมาะกับ VPS ที่ทิ้งได้
  · ต้องการ isolation จริงให้ใช้ sysbox หรือ VM
- ห้าม mount `docker.sock` ของ host หรือ home directory เข้าไป
- จำกัด `mem_limit` / `cpus` / `pids_limit` + สำรอง `/workspace` ก่อนรีเซ็ต

เอกสารเชิงลึกของแต่ละส่วน: `docs/VPS.md` (ติดตั้งบน VPS/tunnel/backup) ·
`docs/WORKSPACES.md` (ขอบเขต proxy + template) · `docs/PREVIEW.md` (host/path mode, ข้อจำกัด) ·
`docs/AUTH.md` (token/cookie/reverse proxy) · `docs/SANDBOX.md` (DinD, threat model, วิธี verify)

## 16. หมายเหตุสำหรับ AI/คนที่มารับงานต่อ

อ่านก่อนแก้โค้ด:

1. **ห้ามผ่อน G1–G6** (allowlist, argv คงที่, path validation, ไม่มี Docker passthrough,
   ไม่มี unix socket ใน harness-web, คีย์ไม่เข้า container) — เป็นเหตุผลที่ระบบนี้ออกแบบมาแบบนี้
2. **การนับ token ต้องไม่แตะไบต์ของ response** — proxy ใช้ tee, ถ้าจะแก้ต้องคงการสตรีม
3. **ทุกอย่างที่เขียนลง container ต้องมาจาก slug ที่ผ่าน validation** และลบได้เฉพาะสิ่งที่
   manifest ของเราเป็นเจ้าของ (`skills/kb-*`, ช่วง marker ใน `APPEND_SYSTEM.md`)
4. **fail-open ของ logging/accounting** — เขียนไฟล์ไม่ได้ต้องไม่ทำให้แชทพัง
5. กฎการ restart: Knowledge/Provider = restart; Policy = restart เฉพาะตอน 0↔N
6. ที่เก็บข้อมูลจริงคือ `/data` (0600) — อย่าเขียนลง repo และอย่า log คีย์
7. **การสร้าง container**: proxy ยอมเฉพาะชื่อ `harness-ws-*` และ allow block ต้องถูก inject
   **ก่อน** global method gate (Dockerfile มี guard `a < g` อยู่แล้ว) — ถ้าแก้ overlay ต้องรัน
   `python3 proxy/test_overlay.py` (16 deny + 14 allow)
8. **HostConfig ของ workspace** สร้างจาก `lib/docker.ts` เท่านั้น: ห้ามส่ง body/field จาก request
   ลงไป, image มาจาก template, ลบได้เฉพาะชื่อใน registry
9. **Preview ต้องต่อเฉพาะ IP ของ container** (จาก Docker inspect) — ห้ามใช้ host/URL จาก request
   ไม่งั้นจะกลายเป็น SSRF proxy
10. **ถ้าเพิ่ม endpoint**: ตัดสินใจว่า public ไหมใน `lib/auth.ts::isPublicPath` และเพิ่มเทสต์
    (มีเคส `assets/../api/targets` กัน path traversal อยู่แล้ว)
11. โค้ดเป็น TypeScript รันด้วย `node --experimental-strip-types` (ไม่มีการ compile) ·
   เทสต์: `cd server && npm test` (183 tests) · ฟรอนต์: `cd web && npm run build` ·
   proxy: `python3 proxy/test_overlay.py`

คำสั่งที่มีประโยชน์:

```bash
docker compose logs -f harness-web          # ดู log ของ harness
docker compose exec harness-web ls -l /data # ไฟล์ config ทั้งหมด
docker exec <target> sh -c 'ls ~/.pi/agent/skills ~/.pi/agent/extensions'
curl -s localhost:2001/api/usage?days=7 | jq '.totals.today'
```

---

*เอกสารนี้สรุปจากซอร์สโค้ดใน `Harness_LungWan/` — รายละเอียดเชิงลึกของแต่ละหัวข้ออยู่ใน
`docs/` ของโปรเจกต์ (CHAT, AI-PROXY, SECURITY, GIT-GUARD, KNOWLEDGE, POLICY, USAGE, API,
UPGRADE, VPS, SANDBOX)*
