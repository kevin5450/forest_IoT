(function () {
  const API_BASE = location.origin;

  function getCube() { 
    const u = new URL(location.href);
    const q = u.searchParams.get("cube");
    if (q) return q;
    try {
      const s = localStorage.getItem("forestSelectedCube");
      if (s) return s;
    } catch {}
    return "Cube1";
  }

  function ymdKST(offsetDays = 0) {
    const ms = Date.now() + (9 * 3600 * 1000) + (offsetDays * 24 * 3600 * 1000);
    return new Date(ms).toISOString().slice(0, 10);
  }

  function fmtTimeKST(iso) {
    if (!iso) return "-";
    const t = new Date(iso).getTime();
    const k = new Date(t + 9 * 3600 * 1000).toISOString();
    return k.slice(11, 16);
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  function setText(el, txt) { if (el) el.textContent = txt; }
  function setRow(id, timeStr, msg) {
    const row = document.querySelector(`#issue-table tbody tr[data-row="${id}"]`);
    if (!row) return;
    const tCell = row.querySelector(".time");
    const mCell = row.querySelector(".msg");
    if (tCell) tCell.textContent = timeStr || "-";
    if (mCell) mCell.textContent = msg || "현재 이슈 없음";
  }
  
  async function fetchDaily(cube, dateStr) {
    const url = `${API_BASE}/api/daily/summary?dev=${encodeURIComponent(cube)}&date=${encodeURIComponent(dateStr)}`;
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const arr = await r.json();
    return (arr && arr[0]) || null;
  }
  
  async function fetchIssues(cube) {
    const url = `${API_BASE}/api/issues/latest?dev=${encodeURIComponent(cube)}`;
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }
  
  function renderDaily(yesterday, daily) {
    // 상단 배지 & 어제 요약
    setText($(".diary-date-badge"), `${yesterday} (KST)`);
    const sumBox = $(".summary");
    if (!sumBox) return;
    let p = sumBox.querySelector(".yesterday-line");
    if (!p) {
      p = document.createElement("p");
      p.className = "yesterday-line";
      sumBox.appendChild(p);
    }
    if (!daily) {
      p.textContent = "일일 평균 데이터가 없습니다.";
    } else {
      const t = daily.avg_temp ?? "-";
      const h = daily.avg_humidity ?? "-";
      const l = daily.avg_lux ?? "-";
      const n = daily.samples ?? 0;
      const c = daily.comment || "-";
      p.textContent = `평균 T ${t}℃, H ${h}%, LUX ${l} ${c}`; 
    }
  }
  
function renderIssues(issue) {
    const tAct = issue?.temperature?.active;
    const hAct = issue?.humidity?.active;

    // 서버가 주는 완성된 메시지를 그대로 사용
    const tMsg = tAct ? tAct.message : "온도 이슈: 데이터 없음";
    const hMsg = hAct ? hAct.message : "습도 이슈: 데이터 없음";

    // 시간 포맷팅
    const tTime = (tAct && tAct.status !== "ok") ? fmtTimeKST(tAct.time_utc) : "-";
    const hTime = (hAct && hAct.status !== "ok") ? fmtTimeKST(hAct.time_utc) : "-";

    // 테이블 행 업데이트
    setRow("temp", tTime, tMsg);
    setRow("hum",  hTime, hMsg);

    // 이슈 여부 판단 (status가 ok가 아니면 이슈 발생)
    const hasBadIssue = (tAct && tAct.status !== "ok") || (hAct && hAct.status !== "ok");

    const title = $("#issue h4");
    if (title) {
      title.textContent = hasBadIssue ? "이슈 발생 내역" : "이슈 없음";
    }

    const msgBox = $("#issue-msg");
    if (msgBox) {
      if (hasBadIssue) {
        msgBox.textContent = [
          (tAct && tAct.status !== "ok") ? `${tAct.message} (발생 ${fmtTimeKST(tAct.time_utc)})` : null,
          (hAct && hAct.status !== "ok") ? `${hAct.message} (발생 ${fmtTimeKST(hAct.time_utc)})` : null
        ].filter(Boolean).join(" / ");
      } else {
        msgBox.textContent = "오늘(자정 이후) 발생한 이슈가 없습니다.";
      }
    }
  }
  async function initDiary() {
    const cube = getCube();
    const yesterday = ymdKST(-1);

    try {
      // 어제 평균
      const daily = await fetchDaily(cube, yesterday);
      renderDaily(yesterday, daily);
    } catch (e) {
      renderDaily(yesterday, null);
    }

    try {
      // 현재/최근 이슈
      const issues = await fetchIssues(cube);
      renderIssues(issues);
    } catch (e) {
      setRow("temp", "-", "불러오기 실패");
      setRow("hum",  "-", "불러오기 실패");
      const title = $("#issue h4"); if (title) title.textContent = "이슈 로딩 실패";
      const msgBox = $("#issue-msg"); if (msgBox) msgBox.textContent = String(e?.message || e);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDiary);
  } else {
    initDiary();
  }
})();
