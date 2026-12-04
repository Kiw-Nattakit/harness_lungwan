# SANDBOX — giving the agent its own Docker (DinD)

The point: the agent gets **full power inside a box** — create containers, build
images, run compose stacks, install packages, open ports — while the machine you
care about stays outside.

```
host dockerd
└── container ai-dind            ← TARGET_CONTAINERS=ai-dind
    ├── dockerd #2              ← the agent's own daemon
    ├── /workspace (volume)     ← the code it edits
    └── pi                      ← harness `docker exec` starts this
```

The harness needs **no code change**: it execs into `ai-dind` exactly like any
other target. Knowledge, Policy, Usage, the git panel and the git guard keep
working, because they only need `docker exec` + the AI proxy.

Files: `sandbox/Dockerfile`, `compose.sandbox.yaml`.

```bash
docker compose -f compose.yaml -f compose.vps.yaml up -d --build   # main stack
docker compose -f compose.sandbox.yaml up -d                       # the jail
# .env: TARGET_CONTAINERS=ai-dind, then recreate the harness
```

---

## 1. Threat model — read this before `privileged: true`

| Your worry | DinD `privileged` | What actually protects you |
|---|---|---|
| "AI จะลบ/พังของในเครื่อง" | ✅ กันได้ | `"/"` ในคำสั่งของ AI = rootfs ของ container ไม่ใช่ของ host |
| "AI เผาดิสก์/CPU" | ⚠️ กันได้ด้วย `mem_limit`, `cpus`, `pids_limit`, volume cap | ตั้งใน `compose.sandbox.yaml` |
| "AI ถูกหลอกจาก repo ที่มันอ่าน (prompt injection)" | ❌ **ไม่พอ** | privileged ≈ สิทธิ์ระดับ host; ต้องใช้ VM หรือ sysbox |

สรุปสั้น: **privileged DinD กันอุบัติเหตุ ไม่กันปรปักษ์** บน VPS ที่ทิ้งได้ถือว่า
ยอมรับได้; บน laptop ไม่ควรใช้

### ทางเลือกที่ปลอดภัยกว่า

| ทาง | เปลี่ยนอะไร | แลกกับ |
|---|---|---|
| **Sysbox** (Linux) | ติดตั้ง `sysbox-runc` ที่ host → ใน `compose.sandbox.yaml` ใส่ `runtime: sysbox-runc` และลบ `privileged: true` | dockerd ทำงานได้จริงโดยไม่ต้อง privileged; ข้อจำกัดบางอย่าง (privileged-in-privileged) |
| **Rootless DinD** | `DIND_TAG=dind-rootless`, เพิ่ม sysctls/`/dev/fuse` | ต้องตั้งค่าเพิ่ม, iptables/port <1024 ยุ่ง, build บางอย่างช้ากว่า (fuse-overlayfs) |
| **VM** (Lima/colima/QEMU/kata) | ย้ายทั้ง stack เข้า VM | หนักกว่า แต่ได้กำแพง hypervisor + kernel ของตัวเอง = ดีที่สุด |

บน VPS: privileged DinD + snapshot ก่อนใช้งาน คือสมดุลที่คุ้มที่สุด

---

## 2. สิ่งที่ AI ทำได้ในกรง

- `docker run/exec/build/compose`, pull image, สร้าง network/volume
- ติดตั้งแพ็กเกจ (`apk/apt/npm/pip`) เพราะรันเป็น root
- รัน server/dev server (ผูกพอร์ตภายในกรง; ไม่มีพอร์ตออกไป host)
- mount ภายในกรงเอง (`/` ของกรง, volume ของกรง)
- แก้ `/workspace` ซึ่งเป็น volume ของกรง

## 3. สิ่งที่อยู่นอกกรง (และต้องอยู่นอกตลอด)

| ห้าม mount เข้าไป | เพราะ |
|---|---|
| `/var/run/docker.sock` ของ host | = คุม host ได้ทั้งหมด (ทำลายเหตุผลของกรง) |
| home directory ของคุณ | ไฟล์ส่วนตัวรั่ว/ถูกลบ |
| volume ของ harness (`harness-data`) | คีย์ AI อยู่ในนั้น |
| พอร์ตของ host | เปิดช่องออกสู่ภายนอก |

`compose.sandbox.yaml` ไม่มี `ports:` และไม่มี bind mount จาก host — ตั้งใจเป็นแบบนั้น

---

## 4. Verify ว่ากรงทำงานจริง

```bash
# 1) inner daemon แยกจาก host
docker exec ai-dind docker ps          # container ที่ AI สร้าง (เริ่มจากว่าง)
docker ps                              # เห็นแค่ ai-dind (+ harness stack)

# 2) "/" ของ AI = rootfs ของกรง ไม่ใช่ host
docker exec ai-dind docker run --rm -v /:/host alpine ls /host
#   → เห็น bin etc proc usr … ของอิมเมจ alpine-in-jail (ไม่ใช่ home/ไฟล์ของคุณ)

# 3) ไม่มี socket ของ host อยู่ในกรง
docker exec ai-dind sh -c 'mount | grep -i docker.sock || echo "no host socket ✔"'

# 4) pi มองเห็น proxy
docker exec ai-dind sh -c 'wget -qO- http://harness-web:2001/api/health || echo unreachable'
```

ถ้าข้อ 2 เห็นไฟล์ส่วนตัวของคุณ → มี bind mount หลุดเข้ามา ให้หยุดและแก้ compose ก่อนใช้ต่อ

---

## 5. Storage / performance

- `/var/lib/docker` ของกรงถูกเก็บใน volume `sandbox-docker` → image อยู่รอดข้ามการ restart
- dind บน volume ปกติใช้ `overlay2`; ถ้า backing fs ซ้อนกันอาจตกไป `vfs` (ช้ามาก) —
  ตรวจ: `docker exec ai-dind docker info | grep -i 'storage driver'`
- ดิสก์เต็มบ่อยที่สุดจาก build cache → `docker exec ai-dind docker system prune -af`
- จำกัดขนาดดิสก์: ทำที่ระดับ host (volume quota / LVM / xfs prjquota) หรือตรวจด้วย `df`

## 6. รีเซ็ตกรง

```bash
# ทิ้งทุกอย่างในกรง (image, container, volume ภายใน) — งานใน /workspace ก็หายด้วย
docker compose -f compose.sandbox.yaml down -v
docker compose -f compose.sandbox.yaml up -d --build
```

สำรอง `/workspace` ก่อนถ้ามีงานค้าง: `docker run --rm -v harness-sandbox_sandbox-work:/w:ro -v $PWD:/b alpine tar czf /b/work.tgz -C /w .`

---

## 7. Checklist ก่อนใช้จริง

- [ ] `privileged: true` เปิดเฉพาะบนเครื่องที่ทิ้งได้ (VPS) — ไม่ใช่ laptop
- [ ] ไม่มี bind mount ของ host นอกจาก volume ของกรง
- [ ] ไม่มี `ports:` ใน `compose.sandbox.yaml`
- [ ] `mem_limit` / `cpus` / `pids_limit` ตั้งแล้ว
- [ ] คีย์ AI เป็นคีย์แยก + มี spend limit
- [ ] ทดสอบ §4 ครบทั้ง 4 ข้อ
- [ ] มี snapshot VPS ก่อนปล่อยให้ AI ทำงานจริง
