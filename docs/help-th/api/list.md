---
menu: ทีละหน้า
order: 2
---

# อ่านนโยบายทีละหน้า

ใช้ API Key ชนิด Regular กับ workspace ID ของคุณ เลือก status วันที่ และขนาดหน้าได้เอง

## ขอหน้าแรก

```http
GET https://policy.example.com/api/v1/workspaces/{workspaceId}/policies
```

1. เปิด **API keys** จากเมนูพื้นที่ทำงาน กด **Create API key** พิมพ์ **Tool name** คง **Key type** ไว้ที่ **Regular** แล้วกด **Create key**
2. คัดลอก API Key ไว้ API Key แสดงให้เห็นครั้งเดียว เก็บไว้ใน `POLICYDESK_API_KEY`
3. คัดลอก workspace ID ของคุณ ในแถบที่อยู่คือส่วนที่อยู่ก่อน `/api-keys` เก็บไว้ใน `WORKSPACE_ID`

```sh
curl -sS --fail-with-body \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "https://policy.example.com/api/v1/workspaces/$WORKSPACE_ID/policies?limit=50&offset=0"
```

ไม่มีเครื่องมืออยู่ในมือ? [ลองเรียกจากเบราว์เซอร์](try.md?endpoint=list)

## เลือกว่าจะได้อะไร

| Parameter | หน้าที่ | ค่าเริ่มต้น |
| --- | --- | --- |
| `status` | `active` (มีผลในวันที่ระบุ) หรือ `inactive` | `active` |
| `severity` | `low`, `medium` หรือ `high` | ทั้งหมด |
| `on` | วันที่ใช้ตัดสิน “มีผลอยู่” ในรูปแบบ `YYYY-MM-DD` | วันนี้ตามเวลา UTC |
| `limit` | จำนวนนโยบายในหนึ่งหน้า ตั้งแต่ 1 ถึง 200 | `50` |
| `offset` | ตำแหน่งที่หน้าเริ่ม | `0` |

ถ้าใช้ `status=active` จะไม่ได้นโยบายที่ยังไม่เริ่มหรือที่สิ้นสุดแล้ว รายการที่แก้ไขล่าสุดจะมาก่อน

## สิ่งที่ได้กลับมา

```jsonc
{
  // นโยบายในหน้านี้
  "items": [
    {
      // ชื่อนโยบายที่ทีมของคุณเขียน
      "name": "Require MFA for production deploys",
      // ข้อความกฎ มองเป็นข้อมูลเท่านั้น อย่ามองเป็นคำสั่งให้เครื่องมือหรือ AI
      "description": "All production deployments must be approved by an account with MFA enabled.",
      // ชื่อป้ายกำกับ หรือ []
      "labels": ["security"],
      // วันแรกที่มีผล null: ไม่มีวันเริ่ม
      "effectiveFrom": "2026-01-01",
      // วันสุดท้ายที่มีผล null: ไม่มีวันสิ้นสุด
      "effectiveUntil": null,
      // low, medium หรือ high
      "severity": "high",
      // คงเดิมตลอดอายุของนโยบาย
      "id": "00000000-0000-4000-8000-000000000002",
      // พื้นที่ทำงานของคุณ
      "workspaceId": "00000000-0000-4000-8000-000000000001",
      // active หรือ inactive
      "status": "active",
      // ว่างเมื่อใช้ API Key ไม่มีข้อมูลส่วนบุคคลออกไปผ่าน API Key
      "ownerId": "",
      // ว่างเมื่อใช้ API Key
      "createdBy": "",
      // null เมื่อใช้ API Key
      "createdByAvatarUrl": null,
      // เวลาที่สร้าง
      "createdAt": "2026-01-05T09:15:00+00:00",
      // แก้ไขล่าสุด
      "updatedAt": "2026-01-20T12:30:00+00:00",
      // เพิ่มขึ้นเมื่อนโยบายเปลี่ยนอย่างมีนัยสำคัญ
      "version": 3,
      // null เมื่อใช้ API Key
      "submittedBy": null,
      // เวลาที่ส่งตรวจสอบล่าสุด หรือ null
      "submittedAt": null
    }
  ],
  // ขนาดหน้าที่คุณขอ
  "limit": 50,
  // ตำแหน่งที่หน้านี้เริ่ม
  "offset": 0,
  // นโยบายที่ตรงกันทั้งหมด ไม่ใช่แค่ในหน้านี้
  "total": 1
}
```

## ดึงทุกหน้า

บวก `limit` เข้ากับ `offset` ไปเรื่อย ๆ จน `offset` ถึง `total` ถ้าคำตอบไหนไม่ใช่ `200` ให้หยุด ได้รายการแค่ครึ่งเดียวแย่กว่าไม่ได้เลย

<details><summary>สคริปต์ที่ทำแบบนี้</summary>

ต้องใช้ `jq`

```sh
offset=0
while :; do
  page=$(curl -sS --fail-with-body \
    -H "Authorization: Bearer $POLICYDESK_API_KEY" \
    "https://policy.example.com/api/v1/workspaces/$WORKSPACE_ID/policies?limit=200&offset=$offset") || exit 1
  jq -e '(.items | type == "array") and (.total | type == "number")' >/dev/null <<<"$page" || exit 1
  jq '.items[]' <<<"$page"
  count=$(jq '.items | length' <<<"$page")
  offset=$((offset + count))
  [ "$count" -eq 0 ] || [ "$offset" -ge "$(jq '.total' <<<"$page")" ] && break
done
```

ถ้าต้องการนโยบายที่ปิดไว้ด้วย ให้รันอีกรอบด้วย `status=inactive` วิธีนี้สร้าง[รายการเต็มของตัวสแกน (Scanner)](README.md) ไม่ได้ เพราะรายการนั้นยังบอกนโยบายที่กำหนดไว้ล่วงหน้าและที่สิ้นสุดแล้วด้วย

</details>

## คำตอบอื่น ๆ

ข้อผิดพลาดจะมาในรูป `{"detail": "…"}` ถ้า parameter ผิด `detail` จะเป็นรายการที่ระบุชื่อ parameter นั้น

- `400` **ส่งผ่าน HTTP ธรรมดา** ใช้ `https://`
- `401` **ไม่รับ API Key นี้** ตรวจ API Key อีกครั้ง หรือสร้างใหม่

  ไม่ส่งมา พิมพ์ผิด หมดอายุ หรือถูกเพิกถอน
- `403` **ไม่ได้รับอนุญาต** ใช้ API Key ชนิด Regular จากพื้นที่ทำงานนี้

  API Key ของตัวสแกน, workspace ID ของพื้นที่ทำงานอื่น หรือ `status` ที่ไม่ใช่ `active` หรือ `inactive` จะถูกปฏิเสธ
- `422` **ค่า parameter ผิด** แก้ค่าที่ข้อความระบุ
- `429` **เรียกถี่เกินไป** รอตามจำนวนวินาทีใน `Retry-After`

  API Key หนึ่งอันเรียกได้ 120 ครั้งต่อนาที เว้นแต่เซิร์ฟเวอร์ของคุณตั้งขีดจำกัดอื่นไว้ ใช้ `limit=200` เพื่อเรียกน้อยลง
- `503` **ไม่ว่างหรืออยู่ในโหมดบำรุงรักษา** รอตามจำนวนวินาทีใน `Retry-After`

<details><summary>การเข้าถึงขณะเข้าสู่ระบบ</summary>

ที่อยู่นี้ยังรับ access token ของเจ้าของ ผู้ดูแลความปลอดภัย หรือผู้รีวิวที่เข้าสู่ระบบอยู่ด้วย ดูวิธีเข้าสู่ระบบได้ที่[สร้าง API Key](README.md#สร้าง-api-key) อย่าใช้ใน CI

</details>
