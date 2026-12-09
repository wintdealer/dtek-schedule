import { chromium } from "playwright"
import {
  checkIsNight, createPeriod, getCurrentTime, getNextDay,
  loadLastMessage, saveLastMessage, deleteLastMessage, useSchedule,
} from "./helpers.js"
import {
  DayTitle, GROUP, hours, PowerState, SHUTDOWNS_DATA_MATCHER,
  SHUTDOWNS_PAGE, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
  RETRIES_TIMEOUT, RETRIES_MAX_COUNT,
} from "./constants.js"

const getShutdownsData = async ({ attempt = 0 } = {}) => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(SHUTDOWNS_PAGE, { waitUntil: "load" })
    const match = (await page.content()).match(SHUTDOWNS_DATA_MATCHER)
    if (!match) throw new Error("not found")
    return JSON.parse(match[1])
  } catch (e) {
    if (attempt < RETRIES_MAX_COUNT) {
      await new Promise((r) => setTimeout(r, RETRIES_TIMEOUT))
      return await getShutdownsData({ attempt: attempt + 1 })
    }
    throw e
  } finally {
    await browser.close()
  }
}

function generateSchedule({ data }) {
  if (!data) return null
  const [schedule, setSchedule] = useSchedule([])
  hours.forEach((hour) => {
    const state = data[hour + 1]
    if (state === PowerState.ON) setSchedule(createPeriod({ hour, power: true }))
    if (state === PowerState.OFF) setSchedule(createPeriod({ hour, power: false }))
    if (state === PowerState.HALF_ON) {
      setSchedule(createPeriod({ hour, endMin: 30, power: true }))
      setSchedule(createPeriod({ hour, startMin: 30, power: false }))
    }
    if (state === PowerState.HALF_OFF) {
      setSchedule(createPeriod({ hour, endMin: 30, power: false }))
      setSchedule(createPeriod({ hour, startMin: 30, power: true }))
    }
  })
  return schedule
}

function generateScheduleText({ title, schedule }) {
  if (!schedule) return null
  const isOff = schedule.some(({ power }) => !power)
  const periods = isOff
    ? schedule.filter(({ power }) => !power).map(({ begin, end }) => `🪫 <code>${begin} — ${end}</code>`)
    : schedule.map(({ begin, end }) => `🔋 <code>${begin} — ${end}</code>`)
  return [`<b>${title}:</b>`, ...periods].join("\n")
}
async function generateScheduleImage({ todayData, tomorrowData }) {
  const row = (title, d) => !d ? "" : `<div style="margin-bottom:14px"><div style="color:#a0a8b4;margin-bottom:6px;font-weight:600">${title}</div><div style="display:grid;grid-template-columns:repeat(12,1fr);gap:5px">${hours.map((h) => {
    const s = d[h + 1]
    const l = (s === PowerState.OFF || s === PowerState.HALF_OFF) ? "#da3633" : "#2ea043"
    const r = (s === PowerState.OFF || s === PowerState.HALF_ON) ? "#da3633" : "#2ea043"
    return `<div style="background:#1e2126;border-radius:5px;overflow:hidden;border:1px solid #2c3036"><div style="font-size:11px;text-align:center;padding:3px 0;color:#cfd6e0">${String(h).padStart(2,"0")}-${String(h+1).padStart(2,"0")}</div><div style="display:flex;height:20px"><div style="width:50%;background:${l}"></div><div style="width:50%;background:${r}"></div></div></div>`
  }).join("")}</div></div>`

  const html = `<html><body style="margin:0;padding:20px;background:#141619;color:#fff;font-family:sans-serif;width:760px"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;border-bottom:1px solid #2c3036;padding-bottom:10px"><b style="font-size:19px">Графік відключень ДТЕК</b><span style="background:#f5c518;color:#141619;font-weight:800;padding:3px 10px;border-radius:7px">Черга ${GROUP}</span></div>${row(DayTitle.TODAY, todayData)}${row(DayTitle.TOMORROW, tomorrowData)}<div style="display:flex;gap:16px;font-size:12px;color:#a0a8b4"><span>🟩 Світло є</span><span>🟥 Відключення</span></div></body></html>`

  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 760, height: 350 }, deviceScaleFactor: 2 })
    await page.setContent(html)
    return await page.screenshot({ type: "png", fullPage: true })
  } finally {
    await browser.close()
  }
}

async function sendNotification({ body, footer, todayData, tomorrowData }) {
  const caption = [body, footer].join("\n\n")
  const last = loadLastMessage() || {}
  const changed = last.body !== body
  const isEdit = Boolean(last.message_id) && Boolean(last.photo) && !changed
  let res

  if (isEdit) {
    res = await fetch(`https://telegram.org{TELEGRAM_BOT_TOKEN}/editMessageCaption`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, message_id: last.message_id, caption, parse_mode: "HTML" }),
    })
  } else {
    const img = await generateScheduleImage({ todayData, tomorrowData })
    const fd = new FormData()
    fd.append("chat_id", TELEGRAM_CHAT_ID)
    fd.append("photo", new Blob([img], { type: "image/png" }), "schedule.png")
    fd.append("caption", caption)
    fd.append("parse_mode", "HTML")
    fd.append("disable_notification", String(checkIsNight()))
    if (last.message_id && changed) {
      fd.append("reply_parameters", JSON.stringify({ message_id: last.message_id, allow_sending_without_reply: true }))
    }
    res = await fetch(`https://telegram.org{TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: "POST", body: fd })
  }

  const data = await res.json()
  if (data.description?.includes("not modified")) return
  if (!data.ok) { deleteLastMessage(); throw Error(data.description) }
  saveLastMessage({ ...data.result, body })
}

async function run() {
  const data = await getShutdownsData()
  const { today } = data
  const tomorrow = getNextDay({ data, day: today })
  const todayData = data.data?.[today]?.[GROUP]
  const tomorrowData = data.data?.[tomorrow]?.[GROUP]
  const todaySchedule = generateSchedule({ data: todayData })
  const tomorrowSchedule = generateSchedule({ data: tomorrowData })
  if (!todaySchedule && !tomorrowSchedule) return
  const body = [
    generateScheduleText({ title: DayTitle.TODAY, schedule: todaySchedule }),
    generateScheduleText({ title: DayTitle.TOMORROW, schedule: tomorrowSchedule }),
  ].filter(Boolean).join("\n\n")
  const footer = [`📢 <i>${data.update}</i>`, `🤖 <i>${getCurrentTime()}</i>`].join("\n")
  await sendNotification({ body, footer, todayData, tomorrowData })
}

run().catch((e) => { console.error(e.message); process.exitCode = 1 })
