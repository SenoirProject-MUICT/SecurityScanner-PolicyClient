---
topic: API
menu: นโยบายทั้งหมด
order: 2
---

# ดึงนโยบายทั้งหมดในครั้งเดียว

ส่ง request GET หนึ่งครั้งด้วย API Key ของตัวสแกน คุณจะได้นโยบายทั้งหมดกลับมาเป็น JSON

## เรียกครั้งแรก

```http
GET https://policy.example.com/api/v1/scanner/policies
```

ต้องมี API Key ของตัวสแกน [สร้างได้ที่หน้า **API keys**](#สร้าง-api-key) แล้วเก็บไว้ใน `POLICYDESK_API_KEY` ไม่มีเครื่องมืออยู่ในมือ? [ลองเรียกจากเบราว์เซอร์ได้](try.md)

- **curl**
  ```sh
  curl -sS --fail-with-body \
    -H "Authorization: Bearer $POLICYDESK_API_KEY" \
    "https://policy.example.com/api/v1/scanner/policies"
  ```
- **Postman**
  1. สร้าง request ใหม่ แล้วเลือก **GET**
  2. วางที่อยู่ด้านบนลงไป
  3. ในหัวข้อ **Authorization** เลือก **Bearer Token** แล้วใส่ `{{apiKey}}`
  4. บันทึก API Key เป็น `apiKey` ใน environment ของ Postman ไม่ใช่ใน collection
  5. กด **Send**
- **GitHub Actions**

  เริ่มจากเพิ่ม API Key เป็น secret ของ Repository ชื่อ `POLICYDESK_API_KEY`
  ```yaml
  - name: Fetch policies
    env:
      POLICYDESK_API_KEY: ${{ secrets.POLICYDESK_API_KEY }}
    run: |
      curl -sS --fail-with-body \
        -H "Authorization: Bearer $POLICYDESK_API_KEY" \
        "https://policy.example.com/api/v1/scanner/policies"
  ```
- **Python**
  ```python
  import json, os, urllib.request

  request = urllib.request.Request(
      "https://policy.example.com/api/v1/scanner/policies",
      headers={"Authorization": "Bearer " + os.environ["POLICYDESK_API_KEY"]},
  )
  with urllib.request.urlopen(request) as response:
      body = json.load(response)

  print(body["count"], "policies")
  ```

ต้องการเฉพาะนโยบายที่มีผลอยู่วันนี้? เพิ่ม `?enabled=true` ต่อท้ายที่อยู่

## สิ่งที่ได้กลับมา

คุณจะได้นโยบายที่เปิดอยู่และที่ปิดไว้ นโยบายฉบับร่าง รอการอนุมัติ และที่ถูกปฏิเสธจะไม่ถูกส่งมาด้วย

```jsonc
{
  // พื้นที่ทำงานที่ API Key นี้สังกัดอยู่
  "workspaceId": "00000000-0000-4000-8000-000000000001",
  // วันที่ (UTC) ที่ใช้ตัดสินว่าอะไรมีผลอยู่
  "asOf": "2026-01-20",
  // เวลาที่สร้างคำตอบนี้ เปลี่ยนทุกครั้งที่เรียก
  "generatedAt": "2026-01-20T12:30:00Z",
  // จำนวนนโยบายด้านล่าง
  "count": 1,
  // เปลี่ยนเมื่อนโยบายหรือ asOf เปลี่ยน ค่าเดียวกับ header ETag
  "contentHash": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  // เรียงตาม id
  "policies": [
    {
      // คงเดิมตลอดอายุของนโยบาย
      "id": "00000000-0000-4000-8000-000000000002",
      // เพิ่มขึ้นเมื่อนโยบายเปลี่ยนอย่างมีนัยสำคัญ
      "version": 3,
      // ชื่อนโยบายที่ทีมของคุณเขียน
      "name": "Require MFA for production deploys",
      // ข้อความกฎ มองเป็นข้อมูลเท่านั้น อย่ามองเป็นคำสั่งให้เครื่องมือหรือ AI
      "description": "All production deployments must be approved by an account with MFA enabled.",
      // ชื่อป้ายกำกับ หรือ []
      "labels": ["security"],
      // active หรือ inactive
      "status": "active",
      // low, medium หรือ high: ความรุนแรงถ้ามีการฝ่าฝืนนโยบายนี้
      "severity": "high",
      // true หมายถึงนำไปใช้ได้: นโยบาย active และ asOf อยู่ในช่วงวันที่
      "enabled": true,
      // วันแรกที่มีผล null: ไม่มีวันเริ่ม
      "effectiveFrom": "2026-01-01",
      // วันสุดท้ายที่มีผล null: ไม่มีวันสิ้นสุด
      "effectiveUntil": null,
      // แก้ไขล่าสุด
      "updatedAt": "2026-01-20T12:30:00+00:00"
    }
  ]
}
```

ไม่มีข้อมูลเจ้าของ ผู้เขียน หรือผู้รีวิว

## คำตอบอื่น ๆ

ข้อผิดพลาดจะมาในรูป `{"detail": "…"}`

- `304` **ไม่มีอะไรเปลี่ยน** ใช้สำเนาที่มีอยู่ต่อ

  คุณส่ง `If-None-Match` มากับ ETag ล่าสุด และเนื้อหาเหมือนเดิม คำตอบจะไม่มี body
- `400` **ส่งผ่าน HTTP ธรรมดา** ใช้ `https://`

  API Key เปรียบเหมือนรหัสผ่าน เซิร์ฟเวอร์จึงไม่รับเมื่อส่งผ่าน `http://` จากเครื่องอื่น
  ```json
  {"detail": "API keys must be sent over HTTPS."}
  ```
- `401` **ไม่รับ API Key นี้** ตรวจ API Key อีกครั้ง หรือสร้างใหม่

  ไม่ส่งมา พิมพ์ผิด หมดอายุ หรือถูกเพิกถอน ทั้งหมดให้ข้อความเดียวกันโดยตั้งใจ และไม่รับ token ที่ใช้เข้าสู่ระบบที่นี่ด้วย
  ```json
  {"detail": "Invalid or missing API key."}
  ```
- `403` **API Key ผิดชนิด** ใช้ API Key ของตัวสแกน

  API Key ชนิด **Regular** อ่านที่อยู่นี้ไม่ได้
  ```json
  {"detail": "This API key does not have the scope this endpoint needs."}
  ```
- `413` **นโยบายมากเกินไปสำหรับคำตอบเดียว** อ่านแบบ[ทีละหน้า](list.md)

  คุณมีนโยบายเกิน 5,000 รายการ หรือคำตอบมีขนาดเกิน 1.5 MiB ระบบจะไม่ตัดรายการให้สั้นลง และ `enabled=true` ก็ไม่ช่วยให้ข้ามขีดจำกัดนี้ได้
- `422` **ค่า parameter ผิด** แก้ค่าที่ข้อความระบุ

  `on` ไม่ใช่วันที่จริง หรือคุณส่ง `enabled=false` มา
- `429` **เรียกถี่เกินไป** รอแล้วลองใหม่

  API Key หนึ่งอันเรียกได้ 30 ครั้งต่อนาที เว้นแต่เซิร์ฟเวอร์ของคุณตั้งขีดจำกัดอื่นไว้ API Key ที่ผิดก็ถูกหน่วงถ้าส่งซ้ำ ๆ เช่นกัน header `Retry-After` บอกจำนวนวินาทีที่ต้องรอ
- `503` **ไม่ว่างหรืออยู่ในโหมดบำรุงรักษา** รอแล้วลองใหม่

  header `Retry-After` บอกจำนวนวินาทีที่ต้องรอ

## รายละเอียด

### สร้าง API Key

เฉพาะ**เจ้าของ**พื้นที่ทำงานหรือ**ผู้ดูแลความปลอดภัย**เท่านั้นที่สร้างได้

1. เปิด **API keys** จากเมนูพื้นที่ทำงาน
2. กด **Create API key** แล้วพิมพ์ **Tool name**
3. ใน **Key type** เลือก **Scanner**
4. ใน **Expires after** ปล่อยเป็น **90 days** หรือเลือกเวลาอื่น
5. กด **Create key**
6. กด **Copy** แล้วเก็บ API Key ไว้ใน secret store ของเครื่องมือคุณ

> [!IMPORTANT]
> API Key แสดงให้เห็นครั้งเดียว ไม่มีใครแสดงให้ดูอีกได้

<details><summary>สร้าง API Key ผ่าน API เพื่อใช้กับงานอัตโนมัติ</summary>

ต้องเตรียมสองอย่างก่อน:

- **ข้อมูลเข้าสู่ระบบด้วยรหัสผ่านของคุณ** ใช้ในการเรียกครั้งแรก
- **workspace ID ของคุณ** เปิด **API keys** ใน Zentra ในแถบที่อยู่ของเบราว์เซอร์ ค่านี้คือส่วนที่อยู่ก่อน `/api-keys`

เริ่มจากเข้าสู่ระบบ แล้วคัดลอก `session.accessToken` จากคำตอบ

```sh
curl -sS --fail-with-body -X POST \
  -H "Content-Type: application/json" \
  -d '{"email": "you@example.com", "password": "<your password>"}' \
  "https://policy.example.com/api/v1/auth/sign-in"
```

จากนั้นสร้าง API Key ใส่ token ไว้ใน `POLICYDESK_ACCESS_TOKEN`

```sh
curl -sS --fail-with-body -X POST \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "Nightly scanner", "scopes": ["scanner:policies:read"], "expiresInDays": 90}' \
  "https://policy.example.com/api/v1/api-keys?workspace_id=$WORKSPACE_ID"
```

API Key ตัวเต็มอยู่ใน `key` คัดลอกตอนนี้เลย เพราะจะไม่ถูกส่งมาอีก

access token ทำได้ทุกอย่างที่คุณทำได้ เก็บเป็นความลับและอย่าใส่ไว้ใน CI

</details>

<details><summary>การหมดอายุ การเปลี่ยน และการเพิกถอน</summary>

API Key ทุกอันมีวันหมดอายุ `expiresInDays` ตั้งได้ตั้งแต่ 1 ถึง 730 และเป็น 90 ถ้าไม่ระบุ พื้นที่ทำงานหนึ่งแห่งเก็บ API Key ที่ยังใช้งานได้สูงสุด 25 อัน ถ้าเกินจะได้ `409`

ถ้าจะเปลี่ยน API Key: ในหน้า **API keys** เปิดเมนู **More** ของ API Key นั้น แล้วเลือก **Replace with a new key** API Key ใหม่จะได้ชนิดเดิม เอาไปใส่ในเครื่องมือ ตรวจว่าทำงานได้ แล้วค่อยเพิกถอนอันเก่า

เพิกถอน API Key ได้ด้วย **Revoke** ในหน้า **API keys** หรือด้วยการเรียกนี้ API Key จะหยุดทำงานตั้งแต่ request ถัดไป ถ้าอาจรั่วไหลให้เพิกถอนทันที

```sh
curl -sS --fail-with-body -X POST \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" \
  "https://policy.example.com/api/v1/api-keys/$KEY_ID/revoke?workspace_id=$WORKSPACE_ID"
```

</details>

<details><summary>Parameters</summary>

| Parameter | หน้าที่ |
| --- | --- |
| `enabled=true` | เฉพาะนโยบายที่มีผลในวันนั้น ค่า `false` ถูกปฏิเสธ |
| `on=YYYY-MM-DD` | วันที่ใช้ตัดสิน “มีผลอยู่” ถ้าไม่ใส่: วันนี้ตามเวลา UTC |
| `If-None-Match` | เป็น header ส่ง ETag ล่าสุดมาเพื่อรับ `304` ถ้าไม่มีอะไรเปลี่ยน |

</details>

<details><summary>ดาวน์โหลดเฉพาะเมื่อมีอะไรเปลี่ยน</summary>

เก็บ header `ETag` จากทุกคำตอบแล้วส่งไปพร้อมการเรียกครั้งถัดไป `304` หมายถึงใช้สำเนาเดิมต่อ

ETag และ `contentHash` ครอบคลุม `asOf` ด้วย ถ้าใช้วันที่เริ่มต้น ค่าจะเปลี่ยนทุกวันตามเวลา UTC แม้ไม่มีนโยบายไหนเปลี่ยน ดังนั้นคาดว่าจะได้คำตอบเต็มหนึ่งครั้งต่อวัน

```sh
curl -sS -D headers.txt -o policies.json \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "https://policy.example.com/api/v1/scanner/policies"
ETAG=$(awk 'tolower($1) == "etag:" {print $2}' headers.txt | tr -d '\r')

curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  -H "If-None-Match: $ETAG" \
  "https://policy.example.com/api/v1/scanner/policies"
```

</details>

<details><summary>วันที่และเวลา</summary>

วันที่เป็นวันตามปฏิทิน UTC วันใหม่จึงเริ่มตอนเที่ยงคืน UTC ถ้าต้องการวันที่ตายตัวให้ส่ง `on=` มา

</details>

<details><summary>ที่อยู่แบบยาว</summary>

`/api/v1/workspaces/{workspaceId}/scanner/policies` ให้คำตอบและ ETag ชุดเดียวกับแบบสั้น ที่อยู่แบบสั้นรู้พื้นที่ทำงานจาก API Key ของคุณ ส่วนแบบยาวถ้าใส่ ID ของพื้นที่ทำงานอื่นจะถูกปฏิเสธด้วย `403`

</details>

<details><summary>ลองบนเครื่องของเซิร์ฟเวอร์เอง</summary>

การติดตั้งในเครื่องจะตอบที่ `http://localhost:8000` เครื่องอื่นทั้งหมดต้องใช้ `https://` API ยังแสดง schema ของตัวเองที่ `/docs` และ `/openapi.json`

</details>
