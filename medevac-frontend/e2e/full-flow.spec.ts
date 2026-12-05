import { expect, test, type Browser, type Page } from '@playwright/test'

/** HANDOFF §8 step 9: one case through Site Medic → Alarm Center → Doctor → Alarm Center (seed users, synthetic data). */

const PATIENT = 'Pasien E2E Sintetis'

async function login(browser: Browser, username: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await page.goto('/login')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!)
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(page.getByRole('navigation', { name: 'Menu utama' })).toBeVisible()
  return page
}

const toast = (page: Page, text: string | RegExp) => expect(page.getByRole('status').filter({ hasText: text }).first()).toBeVisible()

async function openCase(page: Page) {
  await page.getByRole('button', { name: new RegExp(PATIENT) }).click()
}

async function tab(page: Page, name: string) {
  await page.getByRole('tab', { name, exact: true }).click()
}

test('full case flow: draft → info request → escalate → clinical → evacuation → close', async ({ browser }) => {
  // 1. Site Medic creates a draft and submits it.
  const sm = await login(browser, 'medic1')
  await expect(sm).toHaveURL(/\/site-medic/)
  await sm.getByRole('button', { name: '+ New Emergency Case' }).click()
  await toast(sm, /Draft MED-\d{4}-\d{6} dibuat/)
  await sm.getByLabel('Nama Karyawan').fill(PATIENT)
  await sm.getByLabel('Nama Lokasi / Site Name').fill('Offshore Platform Alpha')
  await sm.getByLabel('Events / Kronologi / Mekanisme Trauma').fill('Terjatuh dari tangga (sintetis).')
  // P1.02: a real (synthetic) photo through the browser to MinIO; the API checks its bytes.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await sm.getByLabel('Upload Foto').setInputFiles({ name: 'luka-sintetis.png', mimeType: 'image/png', buffer: png })
  await expect(sm.getByRole('list', { name: 'Lampiran' }).getByText('luka-sintetis.png')).toBeVisible()
  await sm.getByRole('button', { name: 'Submit to Alarm Center' }).click()
  await toast(sm, 'Update dikirim ke Alarm Center.')

  // 2. Alarm Center opens it (claim) and requests more information.
  const ac = await login(browser, 'alarm1')
  await expect(ac).toHaveURL(/\/alarm-center/)
  await openCase(ac)
  await toast(ac, 'Case di-claim (Assigned).')
  await tab(ac, 'Assessment')
  await expect(ac.getByRole('list', { name: 'Lampiran' }).getByText('luka-sintetis.png')).toBeVisible()
  await expect(ac.getByRole('img', { name: 'luka-sintetis.png' })).toBeVisible() // thumbnail via the API
  await tab(ac, 'Alarm Center Review')
  await ac.getByLabel('Notes for Site Medic').fill('Mohon lengkapi usia pasien.')
  await ac.getByRole('button', { name: 'Request More Information' }).click()
  await toast(ac, 'Keputusan diterapkan: Request More Information')

  // 3. Site Medic sees the request and resubmits.
  await sm.reload()
  await openCase(sm)
  await expect(sm.getByText('Mohon lengkapi usia pasien.')).toBeVisible()
  await sm.getByLabel('Usia').fill('41')
  await sm.getByRole('button', { name: 'Submit to Alarm Center' }).click()
  await toast(sm, 'Update dikirim ke Alarm Center.')

  // 4. Alarm Center re-claims (ack), escalate without a doctor fails, then with the on-duty doctor.
  await ac.reload()
  await openCase(ac)
  await toast(ac, 'Case di-claim (Assigned).')
  await tab(ac, 'Alarm Center Review')
  await ac.getByRole('button', { name: 'Escalate to Doctor' }).click()
  await toast(ac, 'Pilih dokter di field Assigned Doctor sebelum Escalate.')
  const doctor = ac.getByLabel('Assigned Doctor')
  await doctor.selectOption((await doctor.locator('option', { hasText: 'Andi Pratama' }).getAttribute('value'))!)
  await ac.getByLabel('Escalation Reason').fill('Curiga fraktur, perlu keputusan dokter.')
  await ac.getByRole('button', { name: 'Escalate to Doctor' }).click()
  await toast(ac, 'Case dieskalasi ke dokter.')

  // 5. Doctor recommends evacuation and submits the clinical decision.
  const dr = await login(browser, 'dokter.utama')
  await expect(dr).toHaveURL(/\/doctor/)
  await openCase(dr)
  await tab(dr, 'Clinical Decision')
  await dr.getByLabel('Diagnosis Utama').fill('Suspek fraktur (sintetis)')
  await dr.getByRole('button', { name: 'Recommend Evacuation' }).click()
  await toast(dr, 'Rekomendasi evakuasi ditambahkan.')
  await dr.getByRole('button', { name: 'Submit to Alarm Center' }).click()
  await toast(dr, 'Clinical Decision dikirim.')

  // 6. Alarm Center: patient picked up, hospital handover, close.
  await ac.reload()
  await openCase(ac)
  await tab(ac, 'Evacuation & Referral')
  await ac.getByLabel('Evacuation Status').selectOption({ label: 'Pasien Dijemput' })
  await ac.getByRole('button', { name: 'Update Evacuation Status' }).click()
  await toast(ac, 'Evakuasi diperbarui.')
  await ac.getByRole('button', { name: 'Confirm Hospital Handover' }).click()
  await toast(ac, 'Serah terima RS dikonfirmasi.')
  await tab(ac, 'Alarm Center Review')
  await ac.getByLabel('Closure Notes').fill('Pasien diserahterimakan ke RS (sintetis).')
  await ac.getByRole('button', { name: 'Close Case', exact: true }).click()
  await toast(ac, 'Case ditutup.')

  // 7. Final Report is available.
  await tab(ac, 'Final Report')
  await expect(ac.getByText('1. Executive Summary')).toBeVisible()
  await expect(ac.getByText('Pasien diserahterimakan ke RS (sintetis).')).toBeVisible()
})
