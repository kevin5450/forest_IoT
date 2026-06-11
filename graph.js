async function render() {
  const cube = new URLSearchParams(location.search).get("cube") || "Cube1";
  $("chart_caption").textContent = caption();

  const r = await fetch(`/api/graph?cube=${cube}&period=${period}&metric=${metric}`);
  const data = await r.json();

  let labels;
  let baseLen;

  if (period === "hourly") {
    labels = last12HoursLabels();
    baseLen = 12;
  } else if (period === "daily") {
    labels = last7DaysLabels();
    baseLen = 7;
  } else {
    labels = last12MonthsLabels();
    baseLen = 12;
  }

  const maxVals = fitToBase(baseLen, data.max);
  const avgVals = fitToBase(baseLen, data.avg);
  const minVals = fitToBase(baseLen, data.min);

  const ctx = $("chart_main").getContext("2d");
  if (chart) chart.destroy();

  chart = new Chart(ctx, buildConfig(labels, maxVals, avgVals, minVals));
}
const pad2 = (n) => String(n).padStart(2, "0");

function last12HoursLabels() {
  const now = new Date();
  const labels = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now);
    d.setHours(now.getHours() - i);
    labels.push(`${d.getHours()}시`);
  }
  return labels;
}

function last7DaysLabels() {
  const now = new Date();
  const labels = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    labels.push(`${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`);
  }
  return labels;
}

function last12MonthsLabels() {
  const now = new Date();
  const labels = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now);
    d.setMonth(now.getMonth() - i);
    labels.push(`${d.getMonth() + 1}월`);
  }
  return labels;
}

function fitToBase(baseLen, series = []) {
  const out = Array(baseLen).fill(null);
  const n = Math.min(series.length, baseLen);
  for (let i = 0; i < n; i++) {
    out[baseLen - n + i] = series[series.length - n + i];
  }
  return out;
}

let period = "hourly";                 // hourly | daily | monthly
let metric = "temp";                   // temp | humidity | lux
let metricLabel = "온도 (°C)";

let chart = null;

const $ = (id) => document.getElementById(id);

function periodText() {
  return period === "hourly" ? "시간별" : period === "daily" ? "일자별" : "월별";
}

function yTitle() {
  if (metric === "temp") return "온도 (°C)";
  if (metric === "humidity") return "습도 (%)";
  return "조도 (lx)";
}

function caption() {
  return `${periodText()} · ${metricLabel}`;
}

function buildConfig(labels, maxVals, avgVals, minVals) {
  let suggestedMin, suggestedMax;
  if (metric === "temp") { suggestedMin = 10; suggestedMax = 30; }
  if (metric === "humidity") { suggestedMin = 20; suggestedMax = 90; }
  // lux는 자동(원하면 suggestedMin/Max 추가 가능)

  return {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "max",
          data: maxVals,
          borderColor: "#f97316",       // 주황
          backgroundColor: "#f97316",
          showLine: false,
          borderWidth: 0,
          pointRadius: 3,
          pointHoverRadius: 5,
          tension: 0.35
        },
        {
          label: "avg",
          data: avgVals,
          borderColor: "#22c55e",       // 초록
          backgroundColor: "#22c55e",
          borderWidth: 2,
          pointRadius: 3,
          pointHoverRadius: 5,
          tension: 0.35
        },
        {
          label: "min",
          data: minVals,
          borderColor: "#38bdf8",       // 하늘색(기존 느낌)
          backgroundColor: "#38bdf8",
          showLine: false,
          borderWidth: 0,
          pointRadius: 3,
          pointHoverRadius: 5,
          tension: 0.35
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,

      layout: {
        padding: {
          top: 24,
          right: 32,
          left: 24
        },
      },

      plugins: {
        legend: {
          display: true,
          labels: { color: "#000000" }  
        },
        datalabels: {
          color: "#000000",   
          anchor: "end",
          align: "top",
          offset: 4,
          font: { size: 11, weight: "bold" },
          display: (ctx) => ctx.dataset.label === "avg",
          formatter: (v) => {
            if (metric === "temp") return v.toFixed(1) + "°";
            if (metric === "humidity") return v.toFixed(0) + "%";
            return v.toFixed(0);
          }
        }
      },

      scales: {
        x: {
          title: { display: true, text: periodText(), color: "#000000" },
          ticks: { color: "#000000" },
          grid: { color: "rgba(0,0,0,0.12)" }
        },
        y: {
          title: { display: true, text: yTitle(), color: "#000000" },
          ticks: { color: "#000000", padding: 8 },
          grid: { color: "rgba(0,0,0,0.12)" },
          suggestedMin,
          suggestedMax,
          grace: "15%"
        }
      }
    },
    plugins: [ChartDataLabels]
  };
}

// 메뉴 열고 닫기
function closeMenus() {
  $("menuPeriod").classList.remove("show");
  $("menuMetric").classList.remove("show");
}

function initControls() {
  const btnPeriod = $("btnPeriod");
  const menuPeriod = $("menuPeriod");
  const btnMetric = $("btnMetric");
  const menuMetric = $("menuMetric");

  btnPeriod.addEventListener("click", (e) => {
    e.stopPropagation();
    menuMetric.classList.remove("show");
    menuPeriod.classList.toggle("show");
  });

  btnMetric.addEventListener("click", (e) => {
    e.stopPropagation();
    menuPeriod.classList.remove("show");
    menuMetric.classList.toggle("show");
  });

  menuPeriod.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-period]");
    if (!b) return;
    period = b.dataset.period;
    btnPeriod.textContent = b.textContent;
    closeMenus();
    render();
  });

  menuMetric.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-metric]");
    if (!b) return;
    metric = b.dataset.metric;
    metricLabel = b.dataset.label;
    btnMetric.textContent = metricLabel;
    closeMenus();
    render();
  });

  document.addEventListener("click", closeMenus);
}

window.addEventListener("DOMContentLoaded", () => {
  initControls();
  render();
});
