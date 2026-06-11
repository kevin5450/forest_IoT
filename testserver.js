require("dotenv").config();
const express = require("express");
const multer = require("multer");
const { MongoClient } = require("mongodb");
const path = require("path");
const fsp = require("fs/promises");
const fs = require("fs");

const PORT = Number(process.env.PORT || 3001);
const MONGODB_URI = process.env.MONGODB_URI || "";
const DB_NAME = process.env.DB_NAME || "forest";
const ENV_CUBES = (process.env.DB_COLLECTIONS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const TEMP_MIN = 18, TEMP_MAX = 27, HUM_MIN = 40, HUM_MAX = 75;
const app = express();
app.use(express.static(__dirname));
app.use(express.json());

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
});

const latestByCube = new Map();
const lastAbnormalByCube = new Map();

let mongoClient = null;
let db = null;
let collNames = [];
let pollTimer = null;
const num = (v) => (Number.isFinite(+v) ? +v : null);
const cubeId = (s) => (typeof s === "string" && /^Cube\d+$/.test(s) ? s : null);

// 정규식을 제거하고 내장 파서를 활용하여 KST(한국 시간)를 보장하도록 단순화된 parseTs
function parseTs(doc) {
  if (doc.timestamp instanceof Date) return new Date(doc.timestamp);
  const s = doc.timestamp_str;
  if (typeof s === "string") {
    if (s.includes("T") && (s.includes("Z") || s.includes("+") || s.includes("-"))) {
      const d = new Date(s);
      return isNaN(d) ? null : d;
    }
    const isoString = s.replace(" ", "T") + "+09:00";
    const d = new Date(isoString);
    return isNaN(d) ? null : d;
  }
  return null;
}

function ingest(doc, collName) {
  const dev = cubeId(doc.device_id) || collName;
  const ts = parseTs(doc) || new Date();
  if (!dev) return;

  const t = num(doc.temp);
  const h = num(doc.humidity);
  const l = num(doc.lux_max ?? doc?.lux?.lux_max);

  const ts_iso = ts.toISOString();
  latestByCube.set(dev, { temp: t, humidity: h, max_lux: l, ts_iso });

  const abn = lastAbnormalByCube.get(dev) || {};
  if (Number.isFinite(t) && (t <= TEMP_MIN || t >= TEMP_MAX)) abn.temp = { value: t, time_utc: ts_iso };
  if (Number.isFinite(h) && (h <= HUM_MIN || h >= HUM_MAX)) abn.humidity = { value: h, time_utc: ts_iso };
  if (abn.temp || abn.humidity) lastAbnormalByCube.set(dev, abn);
}

async function ensureCubeForRaspi(raspiId) {
  const mapColl = db.collection("raspi_map");
  let m = await mapColl.findOne({ raspi_id: raspiId });
  if (m && m.cube) {
    if (!collNames.includes(m.cube)) collNames.push(m.cube);
    return m.cube;
  }
  const last = await mapColl.find().sort({ cube_num: -1 }).limit(1).toArray();
  const nextNum = last[0]?.cube_num ? last[0].cube_num + 1 : 1;
  const cubeIdStr = `Cube${nextNum}`;
  await mapColl.insertOne({
    raspi_id: raspiId,
    cube: cubeIdStr,
    cube_num: nextNum,
    created_at: new Date(),
  });
  if (!collNames.includes(cubeIdStr)) collNames.push(cubeIdStr);
  console.log(`[MAP] new raspi=${raspiId} -> ${cubeIdStr}`);
  return cubeIdStr;
}

async function connectMongo() {
  if (!MONGODB_URI) throw new Error("MONGODB_URI missing");
  mongoClient = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000, ignoreUndefined: true });
  await mongoClient.connect();
  db = mongoClient.db(DB_NAME);
  console.log(`[MONGO] connected db=${DB_NAME}`);
}

async function discoverCollections() {
  if (ENV_CUBES.length) return (collNames = [...ENV_CUBES]);
  const listed = await db.listCollections({}, { nameOnly: true }).toArray();
  collNames = listed.map((x) => x.name).filter((n) => /^Cube\d+$/.test(n));
  if (!collNames.length) console.warn("[MONGO] no Cube collections found");
  return collNames;
}

async function fetchLatestOne(name) {
  const c = db.collection(name);
  const byDate = await c.find({ timestamp_str: { $exists: true } }).sort({ timestamp_str: -1 }).limit(1).toArray();
  if (byDate[0]) return byDate[0];
  const byStr = await c.find({ timestamp: { $type: "string" } }).sort({ timestamp: -1 }).limit(1).toArray();
  return byStr[0] || null;
}

async function seedLatest() {
  if (!collNames.length) return;
  let cnt = 0;
  for (const name of collNames) {
    const doc = await fetchLatestOne(name);
    if (doc) { ingest(doc, name); cnt++; }
  }
  console.log(`[MONGO] seeded ${cnt} device(s)`);
}

async function pollLatest() {
  if (!collNames.length) return;
  for (const name of collNames) {
    const doc = await fetchLatestOne(name);
    if (doc) ingest(doc, name);
  }
}

async function startMongo() {
  await connectMongo();
  await discoverCollections();
  await seedLatest();
  pollTimer = setInterval(pollLatest, 5000);
  console.log("[MONGO] polling every 5s");
}

async function ensureDir(dirPath) {
  await fsp.mkdir(dirPath, { recursive: true });
}

// 서버 시작 시 필요한 기본 폴더 생성
async function ensureUploadBaseDirs() {
  const uploadsRoot = path.join(__dirname, "uploads");
  const latestRoot = path.join(__dirname, "uploads", "latest");

  await ensureDir(uploadsRoot);
  await ensureDir(latestRoot);

  console.log("[INIT] upload base dirs ready");
  console.log("[INIT] uploadsRoot =", uploadsRoot);
  console.log("[INIT] latestRoot  =", latestRoot);
}

app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// 확장자 결정
function getExtensionFromMime(mimetype) {
  if (mimetype === "image/jpeg") return ".jpg";
  if (mimetype === "image/png") return ".png";
  return ".jpg";
}

// 파일 저장
async function saveBufferToFile(file, saveDir, baseName) {
  const ext = getExtensionFromMime(file.mimetype);
  const fileName = `${baseName}${ext}`;
  const absPath = path.join(saveDir, fileName);

  await fsp.writeFile(absPath, file.buffer);

  return {
    fileName,
    absPath,
  };
}

app.get("/api/graph", async (req, res) => {
  try {
    if (!db) throw new Error("DB not ready");
    const cube = typeof req.query.cube === "string" ? req.query.cube : "Cube1";
    const period = typeof req.query.period === "string" ? req.query.period : "hourly";
    const metric = typeof req.query.metric === "string" ? req.query.metric : "temp";

    const limit = period === "hourly" ? 12 : period === "daily" ? 7 : 12;

    const docs = await db.collection("graph")
      .find({ device_id: cube, period })
      .sort({ bucket: -1 })
      .limit(limit)
      .toArray();

    docs.reverse();

    const labels = docs.map(d => {
      const p = getKSTParts(new Date(d.bucket));
      if (period === "hourly") return `${p.hh}시`;
      if (period === "daily") return `${p.m}/${p.d}`;
      return `${p.m}월`;
    });

    const round = (x) => {
      if (x == null || !isFinite(x)) return null;
      if (metric === "lux") return Math.round(x);
      return Math.round(x * 10) / 10;
    };

    return res.json({
      labels,
      min: docs.map(d => round(d?.[metric]?.min)),
      avg: docs.map(d => round(d?.[metric]?.avg)),
      max: docs.map(d => round(d?.[metric]?.max)),
    });
  } catch (e) {
    console.error("[/api/graph] error:", e);
    return res.status(500).json({ error: e.message || String(e) });
  }
});

app.post("/api/ingest", async (req, res) => {
  try {
    if (!db) throw new Error("DB not ready");
    const payload = req.body || {};
    const raspiId = payload.raspi_mac || payload.raspi_id;
    if (!raspiId) return res.status(400).json({ ok: false, error: "raspi_mac (또는 raspi_id) 필드 필요" });

    const dev = await ensureCubeForRaspi(raspiId);

    const { lux, lux_max, lux_dir, temp, humidity, timestamp, timestamp_str } = payload;
    const coll = db.collection(dev);
    const doc = {
      device_id: dev,
      raspi_id: raspiId,
      lux: lux || {},
      lux_max,
      lux_dir,
      temp,
      humidity,
      timestamp: timestamp ? new Date(timestamp) : new Date(),
      timestamp_str: timestamp_str || new Date().toISOString(),
    };

    await coll.insertOne(doc);
    ingest(doc, dev);
    return res.json({ ok: true, cube: dev });
  } catch (e) {
    console.error("[REST ingest] error:", e);
    return res.status(500).json({ ok: false, error: e.message || String(e) });
  }
});

app.post("/api/image", upload.fields([
    { name: "optical_image", maxCount: 1 },
    { name: "infrared_image", maxCount: 1 },
    { name: "thermal_image", maxCount: 1 },
  ]), async (req, res) => {
    try {
      if (!db) throw new Error("DB not ready");

      const raspiId = req.body?.raspi_id;
      if (!raspiId) {
        return res.status(400).json({
          ok: false,
          error: "raspi_id is required",
        });
      }

      const files = req.files || {};
      const opticalFile = files.optical_image?.[0] || null;
      const infraredFile = files.infrared_image?.[0] || null;
      const thermalFile = files.thermal_image?.[0] || null;

      if (!opticalFile && !infraredFile && !thermalFile) {
        return res.status(400).json({
          ok: false,
          error: "at least one image file is required",
        });
      }

      const cube = await ensureCubeForRaspi(raspiId);

      // 예: project/uploads/latest/cube-01/
      const saveDir = path.join(__dirname, "uploads", "latest", cube);
      await ensureDir(saveDir);

      const imagePaths = {};
      const imageMeta = {};

      if (opticalFile) {
        const saved = await saveBufferToFile(opticalFile, saveDir, "optical");
        imagePaths.optical_path = `/uploads/latest/${cube}/${saved.fileName}`;
        imageMeta.optical_updated_at = new Date();
      }

      if (infraredFile) {
        const saved = await saveBufferToFile(infraredFile, saveDir, "infrared");
        imagePaths.infrared_path = `/uploads/latest/${cube}/${saved.fileName}`;
        imageMeta.infrared_updated_at = new Date();
      }

      if (thermalFile) {
        const saved = await saveBufferToFile(thermalFile, saveDir, "thermal");
        imagePaths.thermal_path = `/uploads/latest/${cube}/${saved.fileName}`;
        imageMeta.thermal_updated_at = new Date();
      }

      await db.collection("camera_images_latest").updateOne(
        { raspi_id: raspiId },
        {
          $set: {
            device_id: cube,
            raspi_id: raspiId,
            ...imagePaths,
            ...imageMeta,
            updated_at: new Date(),
          },
        },
        { upsert: true }
      );
      /*
      console.log("[IMAGE] saved:", {
        raspi_id: raspiId,
        cube,
        ...imagePaths,
      });
      */

      return res.json({
        ok: true,
        cube,
        raspi_id: raspiId,
        paths: imagePaths,
      });
    } catch (e) {
      console.error("[REST image] error:", e);
      return res.status(500).json({
        ok: false,
        error: e.message || String(e),
      });
    }
  }
);

app.get("/api/image/latest", async (req, res) => {
  try {
    if (!db) throw new Error("DB not ready");

    const cube = req.query.cube;

    if (!cube) {
      return res.status(400).json({
        ok: false,
        error: "cube query parameter is required",
      });
    }

    const doc = await db.collection("camera_images_latest")
      .find({ device_id: cube })
      .sort({ updated_at: -1 })
      .limit(1)
      .next();

    if (!doc) {
      return res.status(404).json({
        ok: false,
        error: `No image for ${cube}`,
      });
    }

    return res.json({
      ok: true,
      raspi_id: doc.raspi_id || null,
      device_id: doc.device_id || null,
      optical: doc.optical_path || null,
      infrared: doc.infrared_path || null,
      thermal: doc.thermal_path || null,
      updated_at: doc.updated_at || null,
    });
  } catch (e) {
    console.error("[GET latest image] error:", e);
    return res.status(500).json({
      ok: false,
      error: e.message || String(e),
    });
  }
});

app.get("/api/latest", (req, res) => {
  res.set("Cache-Control", "no-store");
  const dev = String(req.query.dev || "all");
  if (dev == "all") {
    const rows = Array.from(latestByCube.entries()).map(([device_id, v]) => ({
      device_id, temp: v.temp, humidity: v.humidity, max_lux: v.max_lux, timestamp_str: v.ts_iso,
    }));
    return res.json(rows);
  }
  const v = latestByCube.get(dev);
  return res.json(v ? { device_id: dev, ...v, timestamp_str: v.ts_iso } : null);
});

app.get("/api/issues/latest", (req, res) => {
  const dev = typeof req.query.dev === "string" ? req.query.dev : null;

  const st = (val, lo, hi, lmsg, hmsg, prefix) => {
    if (val == null) return { status: "no_data", message: `${prefix}데이터 없음` };
    if (val <= lo) return { status: "low", message: `${prefix}${lmsg}` };
    if (val >= hi) return { status: "high", message: `${prefix}${hmsg}` };
    return { status: "ok", message: `${prefix}이슈 발생 없음` };
  };

  const nowBlock = (device_id, v) => {
    const tNow = st(v.temp, TEMP_MIN, TEMP_MAX, "18℃ 이하 (낮음)", "27℃ 이상 (높음)", "온도 이슈: ");
    const hNow = st(v.humidity, HUM_MIN, HUM_MAX, "40% 이하 (건조)", "75% 이상 (습함)", "습도 이슈: ");

    const abn = lastAbnormalByCube.get(device_id) || {};
    
    const wrap = (now, ab, lo, hi, lmsg, hmsg, prefix) => {
      if (now.status !== "ok" && now.status !== "no_data") {
        return { status: now.status, message: now.message, time_utc: v.ts_iso };
      }
      if (ab) {
        const past = st(ab.value, lo, hi, lmsg, hmsg, prefix);
        return { status: past.status, message: past.message, time_utc: ab.time_utc };
      }
      return { status: "ok", message: `${prefix}이슈 발생 없음`, time_utc: v.ts_iso };
    };

    return {
      tNow, hNow,
      tempActive: wrap(tNow, abn.temp, TEMP_MIN, TEMP_MAX, "18℃ 이하 (낮음)", "27℃ 이상 (높음)", "온도 이슈: "),
      humActive: wrap(hNow, abn.humidity, HUM_MIN, HUM_MAX, "40% 이하 (건조)", "75% 이상 (습함)", "습도 이슈: "),
    };
  };

  if (dev) {
    const v0 = latestByCube.get(dev);
    if (!v0) {
      return res.json({
        window_hours: 24, latest: null,
        temperature: { active: null, now: { status: "no_data", message: "최근 24시간 데이터 없음" } },
        humidity: { active: null, now: { status: "no_data", message: "최근 24시간 데이터 없음" } },
      });
    }
    const { tNow, hNow, tempActive, humActive } = nowBlock(dev, v0);
    return res.json({
      window_hours: 24,
      latest: { timestamp_utc: v0.ts_iso, temp: v0.temp, humidity: v0.humidity },
      temperature: { now: tNow, active: tempActive },
      humidity: { now: hNow, active: humActive },
    });
  }

  const all = Array.from(latestByCube.entries()).map(([device_id, v]) => {
    const { tNow, hNow, tempActive, humActive } = nowBlock(device_id, v);
    return {
      device_id, latest: { timestamp_utc: v.ts_iso, temp: v.temp, humidity: v.humidity },
      temperature: { now: tNow, active: tempActive },
      humidity: { now: hNow, active: humActive },
    };
  });
  res.json(all);
});

// 자정 캐시 초기화 스케줄러
function scheduleCacheClear() {
  const clearLoop = () => {
    lastAbnormalByCube.clear();
    console.log("[CACHE] 자정 기준 이슈 캐시(lastAbnormalByCube) 초기화 완료");
    setTimeout(clearLoop, msUntilNextDayKST({ hour: 0, minute: 0, second: 0 }));
  };
  setTimeout(clearLoop, msUntilNextDayKST({ hour: 0, minute: 0, second: 0 }));
}

const r1 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const dailyComment = (T, H) => {
  if (T >= 27 && H >= 75) return "날씨가 더워요, 습도도 높아요. 주의";
  if (T >= 27 && H <= 40) return "덥고 건조해요. 급격한 수분 손실 주의";
  if (T <= 10 && H >= 70) return "매우 쌀쌀하고 습해요. 응결·곰팡이 주의";
  if (T < 18 && H >= 70) return "쌀쌀하고 습해요. 환기/제습 필요";
  if (T < 18 && H <= 49) return "쌀쌀하고 건조해요. 보온/가습 고려";
  if (H >= 70) return "습도가 매우 높아요. 제습/환기 필수";
  if (H <= 49) return "습도가 매우 낮아요. 가습/관수 필요";
  if (T >= 27) return "날씨가 더워요";
  if (T > 18 && T < 27 && H > 49 && H < 70) return "맑네요. 상태가 양호합니다.";
  return "보통입니다.";
};

function formatDateKST(dateUTC) {
  const p = getKSTParts(dateUTC);
  const mm = String(p.m).padStart(2, "0");
  const dd = String(p.d).padStart(2, "0");
  return `${p.y}-${mm}-${dd}`;
}

async function upsertSummaryDoc({ cube, dateStr, stats }) {
  const summary = db.collection("summary");
  const T = r1(stats.temp.avg);
  const H = r1(stats.humidity.avg);
  const L = r1(stats.lux.avg);
  
  await summary.updateOne(
    { device_id: cube, date: dateStr },
    {
      $set: {
        device_id: cube,
        date: dateStr,
        avg_temp: T,
        avg_humidity: H,
        avg_lux: L,
        samples: stats.samples,
        comment: dailyComment(T, H),
        updated_at: new Date(),
      },
    },
    { upsert: true }
  );
}

async function runSummaryJob() {
  const end = startOfDayKST(new Date());       
  const start = addDaysUTC(end, -1);           
  const dateStr = formatDateKST(start);

  for (const cube of collNames) {
    const stats = await aggregateRangeForCube(cube, start, end);
    if (stats) await upsertSummaryDoc({ cube, dateStr, stats });
  }
  console.log(`[SUMMARY] daily summary saved: ${dateStr}`);
}

function scheduleSummaryJobs() {
  const summaryLoop = async () => {
    try { await runSummaryJob(); } catch (e) { console.error("[SUMMARY] error:", e); }
    setTimeout(summaryLoop, 24 * 60 * 60 * 1000);
  };
  setTimeout(summaryLoop, msUntilNextDayKST({ hour: 0, minute: 0, second: 15 }));
  console.log("[SUMMARY] scheduler armed (daily)");
}

async function backfillSummary({ days = 7 } = {}) {
  console.log(`[SUMMARY] backfill start (days=${days})`);
  const endD = startOfDayKST(new Date());
  for (let i = days; i >= 1; i--) {
    const s = addDaysUTC(endD, -i);
    const e = addDaysUTC(s, 1);
    const dateStr = formatDateKST(s);
    for (const cube of collNames) {
      const stats = await aggregateRangeForCube(cube, s, e);
      if (stats) await upsertSummaryDoc({ cube, dateStr, stats });
    }
  }
  console.log("[SUMMARY] backfill done");
}

app.get("/api/daily/summary", async (req, res) => {
  try {
    if (!db || !collNames.length) return res.json([]);
    
    const defaultDate = new Date(new Date().getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
    const dateStr = typeof req.query.date === "string" ? req.query.date : defaultDate;
    const dev = typeof req.query.dev === "string" ? req.query.dev : "all";

    const query = { date: dateStr };
    if (dev !== "all") query.device_id = dev;

    const docs = await db.collection("summary").find(query).toArray();
    res.json(docs);
  } catch (e) {
    console.error("[DAILY] error:", e);
    res.status(500).json({ error: String(e?.message || e) });
  }
});

function kstToUtcDate(y, m, d, hh = 0, mm = 0, ss = 0) {
  return new Date(Date.UTC(y, m - 1, d, hh - 9, mm, ss, 0));
}

function getKSTParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const map = {};
  for (const p of parts) if (p.type !== "literal") map[p.type] = p.value;
  return {
    y: +map.year, m: +map.month, d: +map.day, hh: +map.hour, mm: +map.minute, ss: +map.second,
  };
}

function addHoursUTC(date, hours) { return new Date(date.getTime() + hours * 3600 * 1000); }
function addDaysUTC(date, days) { return new Date(date.getTime() + days * 24 * 3600 * 1000); }
function addMonthsUTC(date, months) {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

function startOfHourKST(date = new Date()) {
  const p = getKSTParts(date);
  return kstToUtcDate(p.y, p.m, p.d, p.hh, 0, 0);
}
function startOfDayKST(date = new Date()) {
  const p = getKSTParts(date);
  return kstToUtcDate(p.y, p.m, p.d, 0, 0, 0);
}
function startOfMonthKST(date = new Date()) {
  const p = getKSTParts(date);
  return kstToUtcDate(p.y, p.m, 1, 0, 0, 0);
}

async function aggregateRangeForCube(cube, startUTC, endUTC) {
  const tz = "Asia/Seoul";
  const coll = db.collection(cube);

  const pipe = [
    {
      $addFields: {
        ts: {
          $ifNull: [
            "$timestamp",
            { $dateFromString: { dateString: "$timestamp_str", timezone: tz } },
          ],
        },
        tVal: { $toDouble: "$temp" },
        hVal: { $toDouble: "$humidity" },
        lVal: { $toDouble: { $ifNull: ["$lux_max", "$lux.lux_max"] } },
      },
    },
    { $match: { ts: { $gte: startUTC, $lt: endUTC } } },
    {
      $group: {
        _id: null,
        t_min: { $min: "$tVal" }, t_avg: { $avg: "$tVal" }, t_max: { $max: "$tVal" },
        h_min: { $min: "$hVal" }, h_avg: { $avg: "$hVal" }, h_max: { $max: "$hVal" },
        l_min: { $min: "$lVal" }, l_avg: { $avg: "$lVal" }, l_max: { $max: "$lVal" },
        samples: { $sum: 1 },
      },
    },
  ];

  const r = (await coll.aggregate(pipe).toArray())[0];
  if (!r || !r.samples) return null;

  return {
    temp: { min: r.t_min, avg: r.t_avg, max: r.t_max },
    humidity: { min: r.h_min, avg: r.h_avg, max: r.h_max },
    lux: { min: r.l_min, avg: r.l_avg, max: r.l_max },
    samples: r.samples,
  };
}

async function upsertGraphDoc({ cube, period, bucketUTC, stats }) {
  const graph = db.collection("graph");
  await graph.updateOne(
    { device_id: cube, period, bucket: bucketUTC },
    {
      $set: {
        device_id: cube, period, bucket: bucketUTC, 
        temp: stats.temp, humidity: stats.humidity, lux: stats.lux,
        samples: stats.samples, updated_at: new Date(),
      },
    },
    { upsert: true }
  );
}

async function runHourlyJob() {
  const end = startOfHourKST(new Date());      
  const start = addHoursUTC(end, -1);          
  for (const cube of collNames) {
    const stats = await aggregateRangeForCube(cube, start, end);
    if (stats) await upsertGraphDoc({ cube, period: "hourly", bucketUTC: start, stats });
  }
  console.log(`[GRAPH] hourly aggregated: ${start.toISOString()} ~ ${end.toISOString()}`);
}

async function runDailyJob() {
  const end = startOfDayKST(new Date());       
  const start = addDaysUTC(end, -1);           
  for (const cube of collNames) {
    const stats = await aggregateRangeForCube(cube, start, end);
    if (stats) await upsertGraphDoc({ cube, period: "daily", bucketUTC: start, stats });
  }
  console.log(`[GRAPH] daily aggregated: ${start.toISOString()} ~ ${end.toISOString()}`);
}

async function runMonthlyJob() {
  const end = startOfMonthKST(new Date()); 
  const p = getKSTParts(new Date(end.getTime() - 1)); 
  const start = kstToUtcDate(p.y, p.m, 1, 0, 0, 0);   
  for (const cube of collNames) {
    const stats = await aggregateRangeForCube(cube, start, end);
    if (stats) await upsertGraphDoc({ cube, period: "monthly", bucketUTC: start, stats });
  }
  console.log(`[GRAPH] monthly aggregated: ${start.toISOString()} ~ ${end.toISOString()}`);
}

function msUntilNextKST({ minute = 0, second = 5 } = {}) {
  const now = new Date();
  const p = getKSTParts(now);
  let target = kstToUtcDate(p.y, p.m, p.d, p.hh, minute, second);
  if (target.getTime() <= now.getTime()) target = addHoursUTC(target, 1);
  return target.getTime() - now.getTime();
}

function msUntilNextDayKST({ hour = 0, minute = 0, second = 10 } = {}) {
  const now = new Date();
  const p = getKSTParts(now);
  let target = kstToUtcDate(p.y, p.m, p.d, hour, minute, second);
  if (target.getTime() <= now.getTime()) target = addDaysUTC(target, 1);
  return target.getTime() - now.getTime();
}

function msUntilNextMonthKST({ day = 1, hour = 0, minute = 0, second = 20 } = {}) {
  const now = new Date();
  const p = getKSTParts(now);
  let target = kstToUtcDate(p.y, p.m, day, hour, minute, second);
  if (target.getTime() <= now.getTime()) {
    const nmY = p.m === 12 ? p.y + 1 : p.y;
    const nmM = p.m === 12 ? 1 : p.m + 1;
    target = kstToUtcDate(nmY, nmM, day, hour, minute, second);
  }
  return target.getTime() - now.getTime();
}

function scheduleGraphJobs() {
  const hourlyLoop = async () => {
    try { await runHourlyJob(); } catch (e) { console.error("[GRAPH] hourly error:", e); }
    setTimeout(hourlyLoop, 60 * 60 * 1000); 
  };
  setTimeout(hourlyLoop, msUntilNextKST({ minute: 0, second: 5 }));

  const dailyLoop = async () => {
    try { await runDailyJob(); } catch (e) { console.error("[GRAPH] daily error:", e); }
    setTimeout(dailyLoop, 24 * 60 * 60 * 1000);
  };
  setTimeout(dailyLoop, msUntilNextDayKST({ hour: 0, minute: 0, second: 10 }));

  const monthlyLoop = async () => {
    try { await runMonthlyJob(); } catch (e) { console.error("[GRAPH] monthly error:", e); }
    setTimeout(monthlyLoop, msUntilNextMonthKST({ day: 1, hour: 0, minute: 0, second: 20 }));
  };
  setTimeout(monthlyLoop, msUntilNextMonthKST({ day: 1, hour: 0, minute: 0, second: 20 }));

  console.log("[GRAPH] scheduler armed (hourly/daily/monthly)");
}

async function backfillAll({ hours = 12, days = 7, months = 12 } = {}) {
  console.log(`[GRAPH] backfill start (hours=${hours}, days=${days}, months=${months})`);

  const endH = startOfHourKST(new Date());
  for (let i = hours; i >= 1; i--) {
    const s = addHoursUTC(endH, -i);
    const e = addHoursUTC(s, 1);
    for (const cube of collNames) {
      const stats = await aggregateRangeForCube(cube, s, e);
      if (stats) await upsertGraphDoc({ cube, period: "hourly", bucketUTC: s, stats });
    }
  }

  const endD = startOfDayKST(new Date());
  for (let i = days; i >= 1; i--) {
    const s = addDaysUTC(endD, -i);
    const e = addDaysUTC(s, 1);
    for (const cube of collNames) {
      const stats = await aggregateRangeForCube(cube, s, e);
      if (stats) await upsertGraphDoc({ cube, period: "daily", bucketUTC: s, stats });
    }
  }

  const endM = startOfMonthKST(new Date()); 
  for (let i = months; i >= 1; i--) {
    const s = addMonthsUTC(endM, -i);
    const e = addMonthsUTC(s, 1);
    for (const cube of collNames) {
      const stats = await aggregateRangeForCube(cube, s, e);
      if (stats) await upsertGraphDoc({ cube, period: "monthly", bucketUTC: s, stats });
    }
  }
  console.log("[GRAPH] backfill done");
}

(async () => {
  try {
    await startMongo();

    await ensureUploadBaseDirs();
    
    // Graph 전용 처리
    await backfillAll({ hours: 12, days: 7, months: 12 });  
    scheduleGraphJobs();

    // Summary 전용 처리
    await backfillSummary({ days: 7 }); 
    scheduleSummaryJobs();

    // 이슈 캐시 비우기 
    scheduleCacheClear();

  } catch (e) {
    console.error("[MONGO] connect error:", e?.message || e);
  }
})();

app.listen(PORT, () => {
  console.log(`[HTTP] http://localhost:${PORT}`);
});