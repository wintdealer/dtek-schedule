import { chromium } from "playwright"

import {
  checkIsNight,
  createPeriod,
  getCurrentTime,
  getNextDay,
  loadLastMessage,
  saveLastMessage,
  deleteLastMessage,
  useSchedule,
} from "./helpers.js"
import {
  DayTitle,
  GROUP,
  hours,
  PowerState,
  SHUTDOWNS_DATA_MATCHER,
  SHUTDOWNS_PAGE,
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
  RETRIES_TIMEOUT,
  RETRIES_MAX_COUNT,
} from "./constants.js"

const getShutdownsData = async ({ attempt = 0 } = {}) => {
  console.log("🌀 Getting shutdowns data...")

  const browser = await chromium.launch({ headless: true })

  try {
    const browserPage = await browser.newPage()
    await browserPage.goto(SHUTDOWNS_PAGE, {
      waitUntil: "load",
    })

    const html = await browserPage.content()
    const match = html.match(SHUTDOWNS_DATA_MATCHER)

    if (!match) {
      throw new Error("not found")
    }

    const data = JSON.parse(match[1])
    console.log("✅ Getting shutdowns data finished.")
    return data
  } catch (error) {
    console.error(`❌ Getting shutdowns data failed: ${error.message}.`)
  } finally {
    await browser.close()
  }

  if (attempt < RETRIES_MAX_COUNT) {
    console.log("🌀 Try getting shutdowns data again...")
    await new Promise((resolve) => setTimeout(resolve, RETRIES_TIMEOUT))
    return await getShutdownsData({ attempt: attempt + 1 })
  }

  throw Error(
    `❌ Getting shutdowns data failed after ${RETRIES_MAX_COUNT} retries.`
  )
}

function generateSchedule({ data }) {
  if (!data) return null

  console.log("🌀 Generating schedule...")

  try {
    const [schedule, setSchedule] = useSchedule([])

    hours.forEach((hour) => {
      const state = data[hour + 1]

      switch (state) {
        case PowerState.ON:
          setSchedule(createPeriod({ hour, power: true }))
          break

        case PowerState.OFF:
          setSchedule(createPeriod({ hour, power: false }))
          break

        case PowerState.HALF_ON:
          setSchedule(createPeriod({ hour, endMin: 30, power: true }))
          setSchedule(createPeriod({ hour, startMin: 30, power: false }))
          break

        case PowerState.HALF_OFF:
          setSchedule(createPeriod({ hour, endMin: 30, power: false }))
          setSchedule(createPeriod({ hour, startMin: 30, power: true }))
          break
      }
    })

    console.log("✅ Generating schedule finished.")

    return schedule
  } catch (error) {
    throw Error(`❌ Generating schedule failed: ${error.message}.`)
  }
}

function generateScheduleText({ title, schedule }) {
  if (!schedule) return null

  const isShutdownsExists = schedule.some(({ power }) => !power)
  isShutdownsExists
    ? console.log(`🪫 Power shutdowns detected: ${title}.`)
    : console.log(`🔋 No power shutdowns: ${title}.`)

  const periods = isShutdownsExists
    ? schedule
        .filter(({ power }) => !power)
        .map(({ begin, end }) => `🪫 <code>${begin} — ${end}</code>`)
    : schedule.map(({ begin, end }) => `🔋 <code>${begin} — ${end}</code>`)

  return [`<b>${title}:</b>`, ...periods].join("\n")
}

function generateMessage({ sections, updatedAt }) {
  console.log("🌀 Generating message...")

  const body = sections.filter(Boolean).join("\n\n")

  const footer = [
    `📢 <i>${updatedAt}</i>`,
    `🤖 <i>${getCurrentTime()}</i>`,
  ].join("\n")

  return { body, footer }
}

async function generateScheduleImage({ todayData, tomorrowData }) {
  console.log("🌀 Generating schedule image...")

  const renderRow = (title, dayData) => {
    if (!dayData) return ""

    const cells = hours
      .map((hour) => {
        const state = dayData[hour + 1]
        let leftClass = "on"
        let rightClass = "on"

        if (state === PowerState.OFF) {
          leftClass = "off"
          rightClass = "off"
        } else if (state === PowerState.HALF_ON) {
          leftClass = "on"
          rightClass = "off"
        } else if (state === PowerState.HALF_OFF) {
          leftClass = "off"
          rightClass = "on"
        }

        const timeLabel = `${String(hour).padStart(2, "0")}-${String(
          hour + 1
        ).padStart(2, "0")}`

        return `
          <div class="cell">
            <div class="time">${timeLabel}</div>
            <div class="bar">
              <div class="half ${leftClass}"></div>
              <div class="half ${rightClass}"></div>
            </div>
          </div>
        `
      })
      .join("")

    return `
      <div class="section">
        <div class="section-title">${title}</div>
        <div class="grid">${cells}</div>
      </div>
    `
  }

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <style>
        body {
          margin: 0;
          padding: 24px;
          background: #141619;
          color: #ffffff;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          width: 780px;
          box-sizing: border-box;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 18px;
          border-bottom: 1px solid #2c3036;
          padding-bottom: 12px;
        }
        .title {
          font-size: 20px;
          font-weight: 700;
        }
        .badge {
          background: #f5c518;
          color: #141619;
          font-weight: 800;
          padding: 4px 12px;
          border-radius: 8px;
          font-size: 16px;
        }
        .section {
          margin-bottom: 18px;
        }
        .section-title {
          font-size: 15px;
          font-weight: 600;
          color: #a0a8b4;
          margin-bottom: 8px;
        }
        .grid {
          display: grid;
          grid-template-columns: repeat(12, 1fr);
          gap: 6px;
        }
        .cell {
          background: #1e2126;
          border-radius: 6px;
          overflow: hidden;
          border: 1px solid #2c3036;
        }
        .time {
          font-size: 11px;
          text-align: center;
          padding: 4px 0;
          color: #cfd6e0;
          font-weight: 600;
        }
        .bar {
          display: flex;
          height: 22px;
        }
        .half {
          width: 50%;
          height: 100%;
        }
        .on {
          background: #2ea043;
        }
        .off {
          background: #da3633;
        }
        .legend {
          display: flex;
          gap: 18px;
          font-size: 13px;
          color: #a0a8b4;
          margin-top: 6px;
        }
        .legend-item {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .dot {
          width: 12px;
          height: 12px;
          border-radius: 3px;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="title">Графік відключень ДТЕК</div>
        <div class="badge">Черга ${GROUP}</div>
      </div>
      ${renderRow(DayTitle.TODAY, todayData)}
      ${renderRow(DayTitle.TOMORROW, tomorrowData)}
      <div class="legend">
        <div class="legend-item"><div class="dot on"></div>Світло є</div>
        <div class="legend-item"><div class="dot off"></div>Відключення</div>
      </div>
    </body>
    </html>
  `

  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({
      viewport: { width: 780, height: 400 },
      deviceScaleFactor: 2,
    })
    await page.setContent(html)
    const buffer = await page.screenshot({ type: "png", fullPage: true })
    console.log("✅ Schedule image generated.")
    return buffer
  } finally {
    await browser.close()
  }
}

async function sendNotification({
  body,
  footer,
  todayData,
  tomorrowData,
  attempt = 0,
}) {
  if (!TELEGRAM_BOT_TOKEN) throw Error("❌ Missing telegram bot token.")
  if (!TELEGRAM_CHAT_ID) throw Error("❌ Missing telegram chat id.")

  console.log("🌀 Sending notification...")

  const caption = [body, footer].join("\n\n")

  const lastMessage = loadLastMessage() || {}
  const isBodyChanged = lastMessage.body !== body
  const isEdit =
    Boolean(lastMessage.message_id) &&
    Boolean(lastMessage.photo) &&
    !isBodyChanged
  const isReply = Boolean(lastMessage.message_id) && isBodyChanged

  try {
    let response

    if (isEdit) {
      response = await fetch(
        `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageCaption`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: TELEGRAM_CHAT_ID,
            message_id: lastMessage.message_id,
            caption,
            parse_mode: "HTML",
          }),
        }
      )
    } else {
      const imageBuffer = await generateScheduleImage({
        todayData,
        tomorrowData,
      })

      const formData = new FormData()
      formData.append("chat_id", TELEGRAM_CHAT_ID)
      formData.append(
        "photo",
        new Blob([imageBuffer], { type: "image/png" }),
        "schedule.png"
      )
      formData.append("caption", caption)
      formData.append("parse_mode", "HTML")
      formData.append("disable_notification", String(checkIsNight()))

      if (isReply) {
        formData.append(
          "reply_parameters",
          JSON.stringify({
            message_id: lastMessage.message_id,
            allow_sending_without_reply: true,
          })
        )
      }

      response = await fetch(
        `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendPhoto`,
        {
          method: "POST",
          body: formData,
        }
      )
    }

    const data = await response.json()

    if (data.description?.includes("not modified")) {
      console.log("🟡 Notification not changed.")
      return
    }
    if (!data.ok) {
      deleteLastMessage()
      throw Error(data.description)
    }

    saveLastMessage({ ...data.result, body })

    console.log("🟢 Notification sent.")
  } catch (error) {console.error(❌ Sending notification failed: ${error.message}.)
if (attempt < RETRIES_MAX_COUNT) {
console.log("🌀 Try sending notification again...")
await new Promise((resolve) => setTimeout(resolve, RETRIES_TIMEOUT))
return await sendNotification({
body,
footer,
todayData,
tomorrowData,
attempt: attempt + 1,
})
}
throw Error(
❌ Sending notification failed after ${RETRIES_MAX_COUNT} retries.
)
}
}
async function run() {
const data = await getShutdownsData()
const { today } = data
const tomorrow = getNextDay({ data, day: today })
const todayData = data.data?.[today]?.[GROUP]
const tomorrowData = data.data?.[tomorrow]?.[GROUP]
const todaySchedule = generateSchedule({ data: todayData })
const tomorrowSchedule = generateSchedule({ data: tomorrowData })
if (!todaySchedule && !tomorrowSchedule) {
console.log("🔋 No schedule.")
return
}
const todayText = generateScheduleText({
title: DayTitle.TODAY,
schedule: todaySchedule,
})
const tomorrowText = generateScheduleText({
title: DayTitle.TOMORROW,
schedule: tomorrowSchedule,
})
const message = generateMessage({
sections: [todayText, tomorrowText],
updatedAt: data.update,
})
await sendNotification({
...message,
todayData,
tomorrowData,
})
}
run().catch((error) => {
console.error(error.message)
process.exitCode = 1
})
