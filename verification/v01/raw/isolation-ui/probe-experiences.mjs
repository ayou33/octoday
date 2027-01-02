import { browserHarness } from '../../../../tests/support.ts'

const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { h: dirs, app, browser } = h
  const first = await app.api('/config/projects', 'POST', { name: '项目甲', directory: dirs.project, icon: { kind: 'emoji', emoji: '🐙' } })
  await app.api('/config/projects', 'POST', { name: '项目乙', directory: dirs.project, icon: { kind: 'emoji', emoji: '📘' } })
  await app.api('/config/iterations', 'POST', { projectId: first.id, name: '首期迭代' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('heading', { name: '记忆与学习', exact: true }).waitFor()
  await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  const group = dialog.getByRole('group', { name: '参与扫描的项目' })
  const card = name => group.locator('.scan-project-card').filter({ has: page.getByRole('button', { name, exact: true }) })
  const range = name => card(name).getByRole('combobox', { name: '范围', exact: true })
  await range('项目乙').waitFor()
  const labels = name => card(name).locator('.scan-project-range > span')
  const measure = async label => {
    const data = await page.evaluate(() => {
      const out = []
      for (const card of document.querySelectorAll('.scan-project-card')) {
        const labelEl = card.querySelector('.scan-project-range > span')
        const selectEl = card.querySelector('.scan-project-range > select')
        const lb = labelEl.getBoundingClientRect()
        const sb = selectEl.getBoundingClientRect()
        const cs = getComputedStyle(selectEl)
        const ls = getComputedStyle(labelEl)
        out.push({
          name: card.querySelector('.scan-project-card-label')?.textContent,
          label: { y: +lb.y.toFixed(3), h: +lb.height.toFixed(3), center: +(lb.y + lb.height / 2).toFixed(3), lineHeight: ls.lineHeight, margin: ls.margin, font: ls.fontSize + ' ' + ls.fontWeight },
          select: { y: +sb.y.toFixed(3), h: +sb.height.toFixed(3), center: +(sb.y + sb.height / 2).toFixed(3), lineHeight: cs.lineHeight, margin: cs.margin, font: cs.fontSize + ' ' + cs.fontWeight, appearance: cs.appearance, boxSizing: cs.boxSizing },
          dialogs: [...document.querySelectorAll('dialog[open]')].map(d => { const r = d.getBoundingClientRect(); const s = getComputedStyle(d); return { y: +r.y.toFixed(3), h: +r.height.toFixed(3), transform: s.transform, anims: d.getAnimations().map(a => ({ state: a.playState, time: a.currentTime })) } }),
        })
      }
      return out
    })
    console.log('--- ' + label + ' ---')
    console.log(JSON.stringify(data, null, 1))
  }
  await measure('immediately after waitFor')
  await page.evaluate(() => document.fonts.ready)
  await measure('after fonts.ready')
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
  await measure('after animations finished')
  // measure at 5 consecutive animation offsets by forcing a new dialog open
  await dialog.getByRole('button', { name: '取消' }).click().catch(() => {})
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
  await range('项目乙').waitFor()
  for (let i = 0; i < 5; i++) {
    const boxes = await page.evaluate(() => {
      const card = document.querySelector('.scan-project-card')
      const lb = card.querySelector('.scan-project-range > span').getBoundingClientRect()
      const sb = card.querySelector('.scan-project-range > select').getBoundingClientRect()
      const d = document.querySelector('dialog[open]')
      return { diff: +((lb.y + lb.height / 2) - (sb.y + sb.height / 2)).toFixed(3), lc: +(lb.y + lb.height / 2).toFixed(3), sc: +(sb.y + sb.height / 2).toFixed(3), transform: d && getComputedStyle(d).transform, anim: d?.getAnimations().map(a => a.playState + ':' + Math.round(Number(a.currentTime))) }
    })
    console.log('early sample ' + i + ' ' + JSON.stringify(boxes))
  }
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
