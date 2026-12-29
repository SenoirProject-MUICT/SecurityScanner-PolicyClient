---
topic: ตัวสแกน (Scanner)
order: 1
---

# เพิ่มตัวสแกนให้ Repository ของคุณ

Zentra จะเปิด Pull Request ที่มีสองไฟล์ให้ คุณตรวจแล้ว merge ได้เลย ยังไม่มีอะไรเปลี่ยนก่อนหน้านั้น

> [!NOTE]
> GitHub App ที่สร้างไว้ก่อนหน้าอาจยังใช้ชื่อ **Policy Desk …** อยู่ เป็นผลิตภัณฑ์เดียวกัน

## ก่อนเริ่ม

- คุณเป็นเจ้าของพื้นที่ทำงานหรือผู้ดูแลความปลอดภัย
- Repository (ที่เก็บโค้ด) เชื่อมต่อกับพื้นที่ทำงานของคุณไว้แล้ว
- คุณซื้อ API Key จาก [TypeSafe](https://typesafe.ai/) ได้ ตัวสแกนต้องใช้ API Key นี้ และเป็นบริการแบบชำระเงิน

## เปิด Pull Request ตั้งค่า

1. ใน Zentra เปิด **Repository** แล้วเลือก Repository ของคุณ
2. เปิดแท็บ **Scanner** แล้วกด **Set up scanner for me**
3. ตรวจดูโฟลเดอร์ที่แนะนำ ต้องมีโฟลเดอร์ skill อย่างน้อยหนึ่งโฟลเดอร์ และโฟลเดอร์ knowledge อย่างน้อยหนึ่งโฟลเดอร์
4. กด **Open pull request** บนมือถือให้กด **Next** ไปจนเห็นปุ่มนี้

| ไฟล์ | หน้าที่ |
| --- | --- |
| `job.yml` | ระบุโฟลเดอร์ที่จะสแกน |
| `.github/workflows/skillscan.yml` | รันตัวสแกนเมื่อมี Pull Request |

ถ้าชื่อ `skillscan.yml` ถูกใช้ไปแล้ว ไฟล์ที่สองจะชื่อ `policydesk-skillscan.yml`

## เพิ่ม API Key ของ TypeSafe

ใน GitHub เปิด **Settings → Secrets and variables → Actions** ของ Repository แล้วเพิ่ม secret ด้วยชื่อนี้ให้ตรงทุกตัวอักษร:

```text
TYPESAFE_API_KEY
```

> [!IMPORTANT]
> Zentra ไม่เคยเห็น API Key นี้ มันอยู่ใน GitHub เท่านั้น

## Merge แล้วรอการสแกนครั้งแรก

เมื่อพอใจแล้วก็ merge Pull Request ได้ แท็บ **Scanner** จะขึ้น **Scanner active** หลังจาก Pull Request ถัดไปที่แก้โฟลเดอร์ซึ่งถูกสแกนได้รับการสแกนแล้ว

## ผลการสแกนบอกอะไรกับ Pull Request

| ผลการสแกน | Checks |
| --- | --- |
| Allow หรือไม่มีอะไรให้สแกน | ผ่าน |
| Review | รอการตัดสินใจใน Zentra |
| Block | ไม่ผ่าน และไม่เข้าสู่การตรวจสอบความปลอดภัย |
| สแกนไม่สำเร็จ | ไม่ผ่าน |

สำหรับผล Review เจ้าของหรือผู้ดูแลความปลอดภัยจะเปิด **Security reviews** แล้วเลือก **Safe** หรือ **Risky** พร้อมเหตุผล **Safe** ทำให้ Checks ผ่าน ส่วน **Risky** ทำให้ Checks ไม่ผ่าน ถ้ามี commit ใหม่ต้องสแกนใหม่

### ใครอนุมัติไม่ได้

คุณตั้ง **Safe** ให้ Pull Request ของตัวเองไม่ได้ ต้องให้คนอื่นเป็นคนตั้ง

<details><summary>เพิ่มเติมเกี่ยวกับกฎนี้</summary>

ผูกบัญชี GitHub ของคุณก่อน เพื่อให้ Zentra แยกคุณออกจากผู้เขียนได้

เจ้าของพื้นที่ทำงานเปิด **Let people approve their own pull requests** ได้ (ที่ **Settings → Approvals** ของพื้นที่ทำงาน ใต้ **Pull requests**) ค่าเริ่มต้นคือปิดอยู่

กฎนี้ยึดตามบัญชีที่เปิด Pull Request ไม่ครอบคลุมคนที่ push commit เข้า Pull Request ของคนอื่น หรือบัญชี GitHub อีกบัญชีหนึ่ง

</details>

## สแกน Pull Request อีกครั้ง

เจ้าของพื้นที่ทำงานหรือผู้ดูแลความปลอดภัยเปิดแท็บ **Pipeline** ของ Pull Request แล้วเลือก **Scan again** และยืนยันได้ ระบบจะรันตัวสแกนบน commit เดิม และใช้ GitHub Actions minutes กับ API Key ของ TypeSafe ของคุณ ผลลัพธ์เดิมยังอยู่ในรายการ

ถ้า GitHub ไม่ตอบ การสแกนอาจเริ่มไปแล้ว กลับมาตรวจอีกครั้งในหนึ่งนาที

## ตั้งให้ Checks นี้เป็นแบบบังคับ

ทำหลัง merge Pull Request ตั้งค่าแล้ว และ Checks ได้ทำงานไปหนึ่งครั้ง

1. ใน GitHub เปิด **Settings** ของ Repository แล้วไปที่ **Rules** (หรือ **Branches**)
2. เปิด **Require status checks to pass**
3. เพิ่ม `Zentra security review` แล้วเลือก Zentra GitHub App ของคุณเป็นแหล่งที่มา ชื่อของมันอยู่ใน Pull Request ตั้งค่า
4. เอา `decision`, `scan` และ `skillscan` ออกจาก Checks ที่บังคับ

> [!WARNING]
> อย่าปล่อยแหล่งที่มาไว้ที่ **any source** เพราะ Workflow ใดก็ได้ใน Repository จะปลอม Checks นี้ได้

<details><summary>branch อื่น fork และการแก้ Workflow</summary>

`Zentra security review` ครอบคลุมเฉพาะ default branch เท่านั้น บน branch อื่นที่มีการป้องกัน ให้บังคับ `Zentra security review (<branch>)`

Pull Request จาก fork หรือ Pull Request ที่แก้ Workflow ของตัวสแกนจะผ่านไม่ได้ ผู้ดูแล Repository ต้องอ่าน diff แล้ว merge แบบ bypass เอง

Pull Request ที่ยังไม่มีการสแกนจะรอจนกว่าจะมีการสแกน

ควรบังคับให้มีการอนุมัติสำหรับการแก้ไฟล์ใต้ `.github/workflows` ต่อไป เช่น ใช้ CODEOWNERS

</details>

## อัปเดต Workflow รุ่นเก่า

ถ้าแท็บ **Scanner** บอกว่า Workflow เก่า ให้กด **Update the scanner workflow** แล้ว merge Pull Request นั้น การอัปเดตนี้ยังแก้ปัญหาความปลอดภัยด้วย จึงควรทำโดยเร็ว

<details><summary>ทำไมเรื่องนี้สำคัญ</summary>

Workflow รุ่นเก่าทำให้ไฟล์ใน Pull Request รันระหว่างการสแกนได้ ปลอมผลลัพธ์ และอ่าน API Key ของ TypeSafe ของคุณได้ Workflow รุ่นเก่ายังไม่มี Checks `Zentra security review` จึงควรอัปเดตก่อนตั้งเป็นแบบบังคับ

ถ้าคุณเขียน Workflow แบบสแกนเต็มรูปแบบผ่าน API เอง ให้เพิ่ม `PYTHONSAFEPATH: "1"` ใน `env` ของขั้นตอนตัวสแกนเอง

ถ้าตั้ง Checks นี้เป็นแบบบังคับไว้แล้ว Pull Request อัปเดตจะแก้ Workflow จึงต้องให้ผู้ดูแล Repository เป็นคน merge แบบ bypass

</details>

## เมื่อมีปัญหา

<details><summary>Set up for me ใช้กับองค์กรของคุณยังไม่ได้</summary>

Zentra เขียนไฟล์ให้บัญชีนั้นยังไม่ได้ หน้าเว็บบอกเหตุผลไว้

</details>

<details><summary>Zentra ต้องได้สิทธิ์เพิ่มอีกหนึ่งอย่างใน GitHub</summary>

เจ้าของบัญชี GitHub อนุมัติได้ที่ **Settings → Installations** เจ้าของแพลตฟอร์มอาจต้องเพิ่มสิทธิ์ให้แอปก่อน จากนั้นกลับมากด **Open pull request** อีกครั้ง

</details>

<details><summary>GitHub ไม่ยอมให้ Zentra เปิด Pull Request</summary>

คัดลอกสองไฟล์ด้วยปุ่มในหน้านั้นแล้วเพิ่มเอง หรือขอให้ผู้ดูแล Repository อนุญาตให้แอปสร้าง branch และ Pull Request ได้

</details>

<details><summary>ตัวสแกนต้องได้รับการดูแล: ไม่มี API Key ของ TypeSafe</summary>

ตรวจชื่อ secret ต้องเป็น `TYPESAFE_API_KEY` ใน Repository นี้หรือที่แชร์ให้ Repository นี้

</details>

<details><summary>ตัวสแกนต้องได้รับการดูแล: job.yml ไม่ถูกต้อง</summary>

เปิด Checks ของตัวสแกนใน GitHub หมายเหตุในนั้นจะบอกบรรทัดที่ต้องแก้

</details>

<details><summary>การตัดสินใจของคุณไม่เปลี่ยน Checks บน GitHub</summary>

หน้าการตรวจสอบความปลอดภัยบอกเหตุผลไว้ กด **Try again** แอปที่สร้างไว้นานแล้วอาจต้องตั้ง **Actions: Read and write** เจ้าของแพลตฟอร์มเป็นคนแก้ แล้วเจ้าของบัญชี GitHub เป็นคนอนุมัติ

</details>

ต้องการให้นโยบายไปอยู่ที่อื่นด้วยไหม [ดึงทั้งหมดในครั้งเดียว](../api/README.md)
