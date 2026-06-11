const canvas = document.getElementById("renderCanvas");
const engine = new BABYLON.Engine(canvas, true);
let allCubes = [];
let allLabels = [];
let selectedCubeName = null;
let minimap;
let sensorData;
let uiManager;

const m = 8;
const n = 8;
const spacingX = 1.5;
const spacingZ = 3;

const totalWidth = n * spacingX;
const totalDepth = m * spacingZ;
const centerX = ((n - 1) * spacingX) / 2;
const centerZ = ((m - 1) * spacingZ) / 2;

const API_BASE = "http://localhost:3001"; //새롭게 추가한 코드
function setSubpageButtonEnabled(enabled) {
  const btn = document.getElementById("open-subpage-btn");
  if (!btn) return;
  btn.disabled = !enabled;
}
setSubpageButtonEnabled(!!selectedCubeName);
fetchIssuesFor(selectedCubeName);

function handleSelection(cubeName, scene) {
  selectedCubeName = (selectedCubeName === cubeName) ? null : cubeName;

  // 안전하게 문자열인지 확인 후 처리
  const minimapName = (typeof selectedCubeName === 'string')
    ? selectedCubeName.replace(/Cube/i, "")
    : null;
  
  if (minimap) {
        minimap.setSelectedCube(minimapName);
    }

  allCubes.forEach(cube => {
    const isSelected = (cube.name === selectedCubeName);
    const targetAlpha = (selectedCubeName === null) ? 1 : (isSelected ? 1 : 0.2);
    cube.getChildMeshes().forEach(mesh => {
      if (mesh.material) {
        mesh.material.alpha = targetAlpha;
        mesh.material.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
      }
    });
  });

  allLabels.forEach(({ label, cube }) => {
    label.alpha = (selectedCubeName === null || cube.name === selectedCubeName) ? 1 : 0.2;
  });

  if (selectedCubeName) {
    sensorData.setSelectedCube(selectedCubeName);
    const selectedCube = allCubes.find(cube => cube.name === selectedCubeName);
    if (selectedCube) {
            moveCameraToTarget(scene.activeCamera, selectedCube.position, scene);
    }
  }
}

class Minimap {
  constructor(m, n, spacingX, spacingZ) {
    this.m = m; this.n = n;
    this.spacingX = spacingX; this.spacingZ = spacingZ;
    this.canvas = document.getElementById('minimap');
    this.ctx = this.canvas.getContext('2d');
    this.selectedCube = null;

    const base = 30;
    this.cellWidth = base;
    this.cellHeight = base * (spacingZ / spacingX);

    this.canvas.width = this.n * this.cellWidth + 40;
    this.canvas.height = this.m * this.cellHeight + 40;

    this.offsetX = 20;
    this.offsetY = 20;

    this.update = this.update.bind(this);
  }

  setSelectedCube(cubeName) {
    const parsed = parseInt(cubeName?.replace(/Cube/i, "")); //대소문자 유연성 추가
    this.selectedCube = isNaN(parsed) ? null : parsed;
  }

  start() { requestAnimationFrame(this.update); }

  update() {
    this.drawGrid();
    if (this.selectedCube) this.drawSelectedCube(this.selectedCube);
    requestAnimationFrame(this.update);
  }

  drawGrid() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.strokeStyle = "#888";
    ctx.fillStyle = "#000";
    ctx.font = "14px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    let c = 1;
    for (let row = 0; row < this.m; row++) {
      for (let col = 0; col < this.n; col++) {
        const x = this.offsetX + col * this.cellWidth;
        const y = this.offsetY + (this.m - 1 - row) * this.cellHeight;
        ctx.strokeRect(x, y, this.cellWidth, this.cellHeight);
        ctx.fillText(String(c++), x + this.cellWidth / 2, y + this.cellHeight / 2);
      }
    }
  }

  drawSelectedCube(num) {
    const ctx = this.ctx;
    const index = num - 1;
    const row = (index / this.n) | 0;
    const col = index % this.n;

    const x = this.offsetX + col * this.cellWidth;
    const y = this.offsetY + (this.m - 1 - row) * this.cellHeight;

    ctx.beginPath();
    ctx.fillStyle = "red";
    ctx.arc(x + this.cellWidth / 2, y + this.cellHeight / 2, 6, 0, Math.PI * 2);
    ctx.fill();
  }
}

class SensorData {
  constructor() {
    this.dataMap = new Map();
    this.currentMode = 'temperature';
    this.selectedCube = null;
    this.displayElement = document.querySelector('.current-value-display');
  }
  placeholder() { return { temperature: null, humidity: null, illuminance: null, timestamp: null }; } // 기존에는 generateRandomData()로 임의값 생성
  setPlaceholder(cubeName) {                                                                          // -> 변경: placeholder()로 빈 상태를 기본값으로 둠
    if (!this.dataMap.has(cubeName)) this.dataMap.set(cubeName, this.placeholder());
  }
  setSelectedCube(cubeName) {
    this.selectedCube = cubeName;
    this.setPlaceholder(cubeName);
    this.updateSelectedCubeInfo(cubeName);
  }
  updateSelectedCubeInfo(cubeName) {
    const d = this.dataMap.get(cubeName);
    if (!d) return;

    const cubeNameElement = document.getElementById('cube-name');
    if (cubeNameElement) {
        cubeNameElement.textContent = `${cubeName}`;
    }

    document.getElementById('temp-value').textContent = (d.temperature ?? '-');
    document.getElementById('humidity-value').textContent = (d.humidity ?? '-');
    document.getElementById('illuminance-value').textContent =
      Number.isFinite(Number(d.illuminance)) ? Number(d.illuminance).toFixed(1) : '-'; // 조도 소수점 1자리 고정, 없으면 -

    let color = null;
    switch (this.currentMode) {
      case 'temperature': color = colorByTemp(d.temperature); break;
      case 'humidity':    color = colorByHum(d.humidity);     break;
      case 'illuminance': color = colorByLux(d.illuminance);  break;
    }

    if (this.displayElement) {
      const bg = `rgb(${(color.r * 255) | 0}, ${(color.g * 255) | 0}, ${(color.b * 255) | 0})`;
      
      // 직접 스타일 설정
      this.displayElement.style.cssText = `background-color:${bg} !important`;

      const bright = (color.r * 255 * 299 + color.g * 255 * 587 + color.b * 255 * 114) / 1000;
      const t = (bright > 128) ? 'black' : 'white';
      const v = document.getElementById('current-value');
      const u = document.getElementById('current-unit');

      if (v && u) {
        v.style.color = u.style.color = t;
        if (this.currentMode === 'temperature') { v.textContent = (d.temperature ?? '-'); u.textContent = '°C'; }
        if (this.currentMode === 'humidity')    { v.textContent = (d.humidity ?? '-');    u.textContent = '%';  }
        if (this.currentMode === 'illuminance') {
          v.textContent = Number.isFinite(Number(d.illuminance)) ? Number(d.illuminance).toFixed(1) : '-';
          u.textContent = 'lux';
        }
      }
    }
  }
}

/* ----------------------- 색/이모지 유틸 ---------------------- */
function numOrNull(v)  { v = Number(v); return Number.isFinite(v) ? v : null; }
function colorByTemp(v){ v=numOrNull(v); if(v==null)return null; if(v>=27)return new BABYLON.Color3(1,0,0);   if(v>=24)return new BABYLON.Color3(1,0.4,0.4); return new BABYLON.Color3(1,0.7,0.7); }
function colorByHum(v) { v=numOrNull(v); if(v==null)return null; if(v>=70)return new BABYLON.Color3(0,0,1);   if(v>=50)return new BABYLON.Color3(0.4,0.4,1); return new BABYLON.Color3(0.7,0.7,1); }
function colorByLux(v) { v=numOrNull(v); if(v==null)return null; if(v>=800)return new BABYLON.Color3(1,1,0);  if(v>=500)return new BABYLON.Color3(1,1,0.4); return new BABYLON.Color3(1,1,0.7); }
function emojiBy(mode, v){
  v = numOrNull(v); if(v==null) return '';
  if(mode==='temperature') return (v>=27)?'🔥':(v>=24)?'😊':'🥶';
  if(mode==='humidity')    return (v>=70)?'💦':(v>=50)?'😊':'💧';
  if(mode==='illuminance') return (v>=800)?'☀️':(v>=500)?'😊':'🔅';
  return '';
}

/* -------------------------- UI 매니저 ------------------------- */
class UIManager {
  constructor(sensorData) {
    this.sensorData = sensorData;
    this.setupEventListeners();
    this.updateReferenceGuide('temperature');
  }
  setupEventListeners() {
    const buttons = document.querySelectorAll('.control-button');
    buttons.forEach(button => {
      button.addEventListener('click', (e) => {
        buttons.forEach(btn => btn.classList.remove('active'));
        e.target.classList.add('active');
        this.sensorData.currentMode = e.target.dataset.type;
        this.updateReferenceGuide(this.sensorData.currentMode);
        this.updateAllCubeColors();
        if (this.sensorData.selectedCube) this.sensorData.updateSelectedCubeInfo(this.sensorData.selectedCube);
      });
    });
  }
  updateReferenceGuide(mode) {
    const guideContent = {
      temperature: `
        <h4>온도 기준표</h4>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(255,0,0);margin-right:5px;"></span> 27°C 이상: 높음</p>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(255,102,102);margin-right:5px;"></span> 24°C ~ 26°C: 적정</p>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(255,179,179);margin-right:5px;"></span> 23°C 이하: 낮음</p>
      `,
      humidity: `
        <h4>습도 기준표</h4>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(0,0,255);margin-right:5px;"></span> 70% 이상: 높음</p>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(102,102,255);margin-right:5px;"></span> 50% ~ 69%: 적정</p>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(179,179,255);margin-right:5px;"></span> 49% 이하: 낮음</p>
      `,
      illuminance: `
        <h4>조도 기준표</h4>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(255,255,0);margin-right:5px;"></span> 800lux 이상: 높음</p>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(255,255,102);margin-right:5px;"></span> 500lux ~ 799lux: 적정</p>
        <p><span style="display:inline-block;width:20px;height:20px;background-color:rgb(255,255,179);margin-right:5px;"></span> 499lux 이하: 낮음</p>
      `
    };
    document.querySelector('.reference-guide').innerHTML = guideContent[mode];
  }
  updateAllCubeColors() {
    allCubes.forEach(cube => this.updateCubeColor(cube));
    this.updateCubeLabels();
  }
  updateCubeColor(cube) {
    const d = this.sensorData.dataMap.get(cube.name);
    if (!d) return;

    let col = null;
    if (this.sensorData.currentMode === 'temperature') col = colorByTemp(d.temperature);
    if (this.sensorData.currentMode === 'humidity')    col = colorByHum(d.humidity);
    if (this.sensorData.currentMode === 'illuminance') col = colorByLux(d.illuminance);
    if (!col) col = new BABYLON.Color3(1, 1, 1);

    if (cube.material) {
      cube.material.diffuseColor = col;
      cube.material.emissiveColor = col.scale(0.5);
    }
    cube.getChildMeshes().forEach(mesh => {
      if (mesh.material) {
        mesh.material.diffuseColor = col;
        mesh.material.emissiveColor = col.scale(0.5);
      }
    });
  }
  updateCubeLabels() { allLabels.forEach(li => this.updateSingleLabelText(li)); }
  updateSingleLabelText(labelInfo) {
    const name = labelInfo.cube.name;
    const d = this.sensorData.dataMap.get(name);
    if (!d) return;
    const t = emojiBy('temperature', d.temperature);
    const h = emojiBy('humidity', d.humidity);
    const l = emojiBy('illuminance', d.illuminance);
    const tb = labelInfo.label.children[0];
    if (tb) tb.text = `${name.replace(/Cube/i, '')}${t}${h}${l}`;
  }
}

/* ---------------------- 카메라 이동 애니메 --------------------- */
function moveCameraToTarget(camera, targetPosition, scene) {
  const currentPos = camera.position.clone();
  const currentTarget = camera.target.clone();

  const newPosition = new BABYLON.Vector3(targetPosition.x, targetPosition.y + 0.6, targetPosition.z + 1);
  const lookAt      = new BABYLON.Vector3(targetPosition.x, targetPosition.y + 0.2, targetPosition.z);

  scene.stopAnimation(camera);

  const posAnim = new BABYLON.Animation("posAnim", "position", 60,
    BABYLON.Animation.ANIMATIONTYPE_VECTOR3, BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT);
  const targetAnim = new BABYLON.Animation("targetAnim", "target", 60,
    BABYLON.Animation.ANIMATIONTYPE_VECTOR3, BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT);

  posAnim.setKeys([{ frame: 0, value: currentPos }, { frame: 30, value: newPosition }]);
  targetAnim.setKeys([{ frame: 0, value: currentTarget }, { frame: 30, value: lookAt }]);

  const easing = new BABYLON.CubicEase();
  easing.setEasingMode(BABYLON.EasingFunction.EASINGMODE_EASEINOUT);
  posAnim.setEasingFunction(easing);
  targetAnim.setEasingFunction(easing);

  camera.animations = [posAnim, targetAnim];
  scene.beginAnimation(camera, 0, 30, false);
}

/* ------------------------ 초기 인스턴스 ------------------------ */
sensorData = new SensorData();
uiManager = new UIManager(sensorData);

function centerHoverPopup() {
  const popup = document.getElementById("hover-popup");
  const rect = canvas.getBoundingClientRect();
  popup.style.left = `${rect.left + rect.width / 2 - popup.offsetWidth / 2}px`;
}

/* ---------- Hover 팝업 실시간 갱신 ---------- */
let hoverCubeName = null;
let hoverTimer = null;

function renderHoverPopup() {
  if (!hoverCubeName) return;
  const d = sensorData.dataMap.get(hoverCubeName) || {};
  const t = numOrNull(d.temperature), h = numOrNull(d.humidity), l = numOrNull(d.illuminance);

  const popup = document.getElementById('hover-popup');
  if (!popup) return;
  popup.style.display = 'block';
  document.getElementById('hover-name').textContent = hoverCubeName;
  document.getElementById('hover-temp').textContent = Number.isFinite(t) ? `${t.toFixed(1)}` : '-';
  document.getElementById('hover-humidity').textContent = Number.isFinite(h) ? `${h.toFixed(1)}` : '-';
  document.getElementById('hover-illuminance').textContent = Number.isFinite(l) ? `${l.toFixed(1)}` : '-';
}
function startHoverUpdater() {
  if (hoverTimer) return;
  hoverTimer = setInterval(renderHoverPopup, 250);
}
function stopHoverUpdater() {
  if (hoverTimer) { clearInterval(hoverTimer); hoverTimer = null; }
  const popup = document.getElementById('hover-popup');
  if (popup) popup.style.display = 'none';
}

const createScene = async function () {
    const scene = new BABYLON.Scene(engine);

    // 스카이박스 생성
    const skybox = BABYLON.MeshBuilder.CreateBox("skyBox", { size: 1000 }, scene);
    const skyboxMaterial = new BABYLON.StandardMaterial("skyBox", scene);
    skyboxMaterial.backFaceCulling = false;
    skyboxMaterial.disableLighting = true;
    skyboxMaterial.diffuseColor = new BABYLON.Color3(0, 0, 0);
    skyboxMaterial.specularColor = new BABYLON.Color3(0, 0, 0);
    skyboxMaterial.emissiveColor = new BABYLON.Color3(0.53, 0.81, 0.98);
    skybox.material = skyboxMaterial;

    // 카메라 생성 및 설정
    const camera = new BABYLON.ArcRotateCamera("Camera",
        Math.PI / 2,
        Math.PI / 2.2,
        20,
        new BABYLON.Vector3(centerX, 0, centerZ), scene);
    camera.attachControl(canvas, true);
    camera.inertia = 0;
    camera.panningInertia = 0;
    camera.wheelPrecision = 30;
    camera.angularSensibilityX = 1000;
    camera.angularSensibilityY = 1000;
    camera.lowerRadiusLimit = 1.5;
    camera.upperRadiusLimit = 100;
    camera.lowerBetaLimit = 0.3;
    camera.upperBetaLimit = Math.PI / 2.05;
    camera.setTarget(new BABYLON.Vector3(centerX, 0.5, centerZ));

    // 마우스 휠 줌 제어
    const zoomRangeLimit = 50;
    canvas.addEventListener("wheel", function (evt) {
        evt.preventDefault();
        const pickResult = scene.pick(evt.clientX, evt.clientY);
        if (!pickResult.hit || !pickResult.pickedPoint) return;

        const pickPoint = pickResult.pickedPoint;
        const dx = pickPoint.x - centerX;
        const dz = pickPoint.z - centerZ;
        const distance = Math.sqrt(dx * dx + dz * dz);

        if (distance > zoomRangeLimit) return;

        const zoomDirection = evt.deltaY > 0 ? 1 : -1;
        const zoomAmount = 2.5;
        const targetRadius = BABYLON.Scalar.Clamp(
            camera.radius + zoomDirection * zoomAmount,
            camera.lowerRadiusLimit,
            camera.upperRadiusLimit
        );

        const adjustedTarget = BABYLON.Vector3.Lerp(
            camera.target,
            pickPoint,
            0.4
        );

        scene.stopAnimation(camera);

        BABYLON.Animation.CreateAndStartAnimation("zoomTarget", camera, "target",
            60, 20, camera.target.clone(), adjustedTarget, BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT);

        BABYLON.Animation.CreateAndStartAnimation("zoomRadius", camera, "radius",
            60, 20, camera.radius, targetRadius, BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT);
    }, { passive: false });

    new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene);

    // 땅 생성 및 재질 적용
    const ground = BABYLON.MeshBuilder.CreateGround("ground", {
        width: totalWidth + spacingX,
        height: totalDepth + spacingZ
    }, scene);
    ground.position.x = centerX;
    ground.position.z = centerZ;
    ground.position.y = -0.01;

    const underGround = BABYLON.MeshBuilder.CreateGround("underGround", {
        width: 1000,
        height: 1000
    }, scene);
    underGround.position.y = -0.2;

    const dirtPBR = new BABYLON.PBRMaterial("dirtPBR", scene);
    const basePath = "models/";
    dirtPBR.albedoTexture = new BABYLON.Texture(basePath + "Ground048_2K-JPG_Color.jpg", scene);
    dirtPBR.bumpTexture = new BABYLON.Texture(basePath + "Ground048_2K-JPG_NormalGL.jpg", scene);
    dirtPBR.metallicTexture = new BABYLON.Texture(basePath + "Ground048_2K-JPG_Roughness.jpg", scene);
    dirtPBR.useRoughnessFromMetallicTextureAlpha = false;
    dirtPBR.roughness = 1;
    dirtPBR.metallic = 0;
    dirtPBR.albedoTexture.uScale = 10;
    dirtPBR.albedoTexture.vScale = 10;
    dirtPBR.bumpTexture.uScale = 10;
    dirtPBR.bumpTexture.vScale = 10;
    dirtPBR.metallicTexture.uScale = 10;
    dirtPBR.metallicTexture.vScale = 10;
    underGround.material = dirtPBR;

    const groundMat = new BABYLON.StandardMaterial("groundMat", scene);
    const groundTex = new BABYLON.Texture("models/brown_mud_dry_diff_2k.jpg", scene);
    groundTex.uScale = n + 1;
    groundTex.vScale = m + 1;
    groundMat.diffuseTexture = groundTex;
    ground.material = groundMat;

    const advancedTexture = BABYLON.GUI.AdvancedDynamicTexture.CreateFullscreenUI("UI");

  // ----- 큐브 모델 로딩 및 큐브, 라벨 생성 부분 -----
    BABYLON.SceneLoader.ImportMesh(null, "models/", "cube.gltf", scene, function (meshes) {
        const original = meshes[0];
        original.setEnabled(false);

        let labelCounter = 1;
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                const x = j * spacingX;
                const z = i * spacingZ;

                // 큐브 복제 및 이름 설정 ("Cube" + labelCounter)
                const clone = original.clone(`Cube${labelCounter}`);
                clone.position.x = x;
                clone.position.z = z;
                clone.setEnabled(true);
                clone.name = `Cube${labelCounter}`;
                allCubes.push(clone);

                // 모든 하위 메시를 클릭 가능 + 개별 재질로 복사
                clone.getChildMeshes().forEach((mesh, index) => {
                    mesh.isPickable = true;

                    const newMat = new BABYLON.StandardMaterial(`mat_${labelCounter}_${index}`, scene);
                    newMat.diffuseColor = new BABYLON.Color3(1, 1, 1);
                    newMat.alpha = 1;
                    newMat.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
                    newMat.needDepthPrePass = true;
                    mesh.material = newMat;

                    mesh.actionManager = new BABYLON.ActionManager(scene);
                    mesh.actionManager.registerAction(
                        new BABYLON.ExecuteCodeAction(
                            BABYLON.ActionManager.OnPickTrigger,
                            () => {
                                handleSelection(clone.name, scene);
                            }
                        )
                    );
                });

                // 큐브의 이름을 라벨 텍스트와 동일하게 설정
                const cubeName = "Cube" + labelCounter;
                clone.name = cubeName;
                allCubes.push(clone);

                // 라벨 생성 (텍스트도 "Cube" + labelCounter)
                const label = new BABYLON.GUI.Rectangle("label_" + labelCounter);
                label.background = "black";
                label.height = "25px";
                label.width = "80px";
                label.cornerRadius = 5;
                label.thickness = 0;
                label.alpha = 0.7;

        const text = new BABYLON.GUI.TextBlock();
        text.text = clone.name.replace("Cube", "");
        text.color = "white";
        text.fontSize = 15;
        label.addControl(text);

        const labelNode = new BABYLON.TransformNode("labelNode_" + labelCounter, scene);
        labelNode.position = new BABYLON.Vector3(x, 0.35, z);
        advancedTexture.addControl(label);
        label.linkWithMesh(labelNode);
        label.linkOffsetY = -10;

        // === Hover 팝업: 중앙 루프 방식으로 통일 ===
        label.onPointerEnterObservable.add(() => {
          hoverCubeName = clone.name;
          centerHoverPopup();   // 위치 갱신
          renderHoverPopup();   // 즉시 1회 그림
          startHoverUpdater();  // 이후 주기 갱신
        });
        label.onPointerOutObservable.add(() => {
          hoverCubeName = null;
          stopHoverUpdater();   // 타이머 정리 + 숨김
        });

        // 라벨 클릭: 선택 토글만
        label.isPointerBlocker = true;
        label.onPointerUpObservable.add(() => {
          const isAlreadySelected = (selectedCubeName === clone.name);
          handleSelection(isAlreadySelected ? null : clone.name, scene);
        });

        // 등록 후 초기화
        const li = { label, cube: clone };
        allLabels.push(li);

        // 새 구조: 빈 슬롯만 미리 확보(랜덤 주입 X)
        sensorData.setPlaceholder(clone.name);

        // 라벨 텍스트/큐브 색상 최신화 (이모지·색상 규칙 적용)
        uiManager.updateSingleLabelText(li);
        uiManager.updateCubeColor(clone);

        labelCounter++;

      }
    }
    allCubes.forEach(cube => {
        sensorData.updateCubeData(cube.name);
        uiManager.updateCubeColor(cube);
        uiManager.updateLabelEmojis(cube.name);
    });
  });

  // 빈공간 클릭 → 선택 해제
  scene.onPointerObservable.add((pointerInfo) => {
        if (pointerInfo.type === BABYLON.PointerEventTypes.POINTERDOWN) {
            const pick = pointerInfo.pickInfo;

            // 아무것도 선택되지 않았거나, 선택된 것이 큐브나 라벨이 아닐 경우
            const pickedMesh = pick.pickedMesh;
            const isCube = allCubes.some(cube => cube.getChildMeshes().includes(pickedMesh));
            const isLabelNode = allLabels.some(({ label }) => label._linkedMesh === pickedMesh);

            if (!isCube && !isLabelNode) {
                // 빈 공간 클릭 → 선택 해제
                handleSelection(null, scene);
            }
        }
    });

    // ----- 온실 모델 로딩 -----
    BABYLON.SceneLoader.ImportMesh(
        null,
        "models/",
        "greenhouse.gltf",
        scene,
        function (meshes) {
            meshes.forEach(mesh => {
                mesh.isPickable = false;
            });
            const greenhouse = meshes[0];
            const groundWidth = totalWidth + spacingX;
            const groundDepth = totalDepth + spacingZ;
            const originalWidth = 10;
            const originalDepth = 10;
            const scaleX = groundWidth / originalWidth;
            const scaleZ = groundDepth / originalDepth;
            greenhouse.scaling = new BABYLON.Vector3(scaleX, 1, scaleZ);
            greenhouse.position.x = centerX;
            greenhouse.position.z = centerZ;
            greenhouse.position.y = 0;
        }
    );
    // -----------------------

    return scene;
};

createScene().then((scene) => {
  window._sceneRef = scene;
  minimap = new Minimap(m, n, spacingX, spacingZ);
  minimap.start();
  engine.runRenderLoop(() => { scene.render(); });
});
window.addEventListener("resize", () => { engine.resize(); if (hoverCubeName) centerHoverPopup(); });


// ───────────── 여기서부터 메인 구현 ─────────────
/* ------------- 서브페이지는 버튼/앵커로만 오픈 ------------- */
(function bindOpenButton() {  // 즉시 실행 함수: 페이지 로드 시 바로 버튼/링크에 이벤트를 걸어줌
  let btn = document.getElementById('open-subpage-btn');  // id="open-subpage-btn" 버튼을 가져옴
  let anchor = null;  // 앵커 태그를 위한 변수 초기화

  // fallback: 만약 버튼이 없을 경우, <a href="forestsubpage.html"> 링크를 찾아 사용
  if (!btn) {  
    anchor = document.querySelector('a[href*="forestsubpage.html"]');  // forestsubpage.html을 포함한 <a>를 찾음
    if (!anchor) return;  // 버튼도 없고 앵커도 없으면 함수 종료
    anchor.addEventListener('click', (e) => {  // 앵커 클릭 시 실행
      e.preventDefault();  // 기본 이동 동작 막기
      const cubeName = selectedCubeName;  // 현재 선택된 큐브 이름
      if (!cubeName) { alert('먼저 큐브를 선택해주세요.'); return; }  // 선택이 없으면 경고
      // 선택된 큐브 데이터를 localStorage에 저장
      const data = sensorData?.dataMap?.get(cubeName) || {};  
      const payload = { cubeName, mode: sensorData.currentMode, data, ts: Date.now() };  
      localStorage.setItem(`cubeData:${cubeName}`, JSON.stringify(payload));  
      // 새 창으로 forestsubpage.html 열기 (큐브 이름을 쿼리스트링으로 전달)
      window.open(`forestsubpage.html?cube=${encodeURIComponent(cubeName)}`, "_blank");
    });
    return;  // fallback 처리 끝나면 함수 종료
  }

  // 버튼이 존재할 때
  setSubpageButtonEnabled(!!selectedCubeName);  // 버튼 활성화 여부: 큐브 선택 여부에 따라
  btn.addEventListener('click', () => {  // 버튼 클릭 시 실행
    const cubeName = selectedCubeName;  // 현재 선택된 큐브
    if (!cubeName) {  // 선택 없으면 경고
      alert('먼저 큐브를 선택해주세요.');
      return;
    }
    // localStorage에 큐브 데이터 저장
    const data = sensorData?.dataMap?.get(cubeName) || {};
    const payload = { cubeName, mode: sensorData.currentMode, data, ts: Date.now() };
    localStorage.setItem(`cubeData:${cubeName}`, JSON.stringify(payload));
    // 새 창으로 forestsubpage.html 열기
    window.open(`forestsubpage.html?cube=${encodeURIComponent(cubeName)}`, "_blank");
  });
})();  // 즉시 실행 끝

/* ------------------------- 이슈 메시지 (서버 API 사용) ------------------------ */
function ensureIssueBox() {  // 큐브 데이터 옆에 "이슈 박스" DOM이 있는지 확인/생성
  const box = document.querySelector('.cube-data');  // .cube-data 요소를 찾음
  if (!box) return null;  // 없으면 null 반환
  let el = document.getElementById('issue-msg');  // 이미 존재하는 박스를 찾음
  if (!el) {  // 없으면 새로 생성
    el = document.createElement('div');
    el.id = 'issue-msg';
    // CSS 스타일 직접 적용
    el.style.marginTop = '8px';
    el.style.padding = '8px';
    el.style.borderRadius = '6px';
    el.style.fontSize = '0.95em';
    el.style.lineHeight = '1.4';
    el.style.background = '#ffffff';
    el.style.border = '1px solid #eee';
    box.appendChild(el);  // 부모 박스에 붙이기
  }
  return el;  // issue-msg 요소 반환
}

function renderIssuesFromServer(cubeName, data) {  // 서버에서 받은 이슈 데이터를 DOM에 표시
  const el = ensureIssueBox();  // 박스 확보
  if (!el) return;

  if (!cubeName) {  // 큐브가 선택되지 않은 경우
    el.textContent = '선택된 큐브가 없습니다.';
    el.style.color = '#333';
    el.style.background = '#fff';
    el.style.borderColor = '#eee';
    return;
  }

  // 서버 응답(JSON)에서 필요한 데이터 꺼내기
  const nowT = data?.temperature?.now;  // 현재 온도 상태
  const nowH = data?.humidity?.now;     // 현재 습도 상태
  const ts   = data?.latest?.timestamp_utc || null;  // 최신 데이터의 시간

  const issues = [];  // 문제가 있으면 담을 배열
  if (nowT && nowT.status && nowT.status !== 'ok' && nowT.status !== 'no_data') issues.push(nowT.message);
  if (nowH && nowH.status && nowH.status !== 'ok' && nowH.status !== 'no_data') issues.push(nowH.message);

  const ok = issues.length === 0;  // 문제가 없으면 true
  const msg = ok ? '현재 이슈 없음' : issues.join(', ');  // 메시지 구성
  const time = ts ? new Date(ts).toLocaleString() : '-';  // 시간 표시

  // 텍스트 출력
  el.textContent = `[${cubeName}] ${msg} • ${time}`;
  // 스타일 색상도 문제 여부에 따라 변경
  if (ok) {
    el.style.color = '#106113'; el.style.background = '#ebffed'; el.style.borderColor = '#c9f0ce';
  } else {
    el.style.color = '#7a1a1a'; el.style.background = '#ffecec'; el.style.borderColor = '#ffc9c9';
  }
}

async function fetchIssuesFor(cubeName) {  // 특정 큐브의 이슈 정보를 서버에서 가져옴
  if (!cubeName) { renderIssuesFromServer(null, null); return; }  // 선택 안 돼 있으면 기본 메시지 출력
  try {
    // /api/issues/latest?dev=Cube1 이런 식으로 요청
    const res = await fetch(`${API_BASE}/api/issues/latest?dev=${encodeURIComponent(cubeName)}`, { cache: 'no-store' });
    const json = await res.json();  // JSON으로 파싱
    renderIssuesFromServer(cubeName, json);  // DOM에 반영
  } catch (e) {
    console.warn('[ISSUES] fetch error', e);  // 에러 로그 출력
  }
}

/* ------------------------- Mongo 브리지 ------------------------ */
function normalizeCubeName(id) {  // 다양한 id 형식을 "Cube숫자" 꼴로 표준화
  if (id === null || id === undefined) return null;
  const s = String(id);  // 문자열 변환
  const m = s.match(/(\d{1,3})/);  // 숫자 부분만 추출 (1~3자리)
  if (!m) return null;
  const n = parseInt(m[1], 10);  // 정수 변환
  if (!Number.isFinite(n) || n < 1 || n > 64) return null;  // 1~64 범위 아니면 무효
  return `Cube${n}`;
}

function toNum(v) {  // 값이 숫자인지 확인 후 변환
  if (v === null || v === undefined) return null;
  const x = typeof v === 'string' ? parseFloat(v) : Number(v);
  return Number.isFinite(x) ? x : null;
}

(async function mongoBridge() {  // MongoDB 데이터 -> 화면 반영 브리지
  function applyDoc(doc) {  // DB 문서 한 건을 화면/상태에 반영
    const cubeName = normalizeCubeName(
      doc.device_id ?? doc.deviceId ?? doc.node ?? doc.id  // 여러 필드명 중 하나 사용
    );
    if (!cubeName) return;

    // 센서 값 추출
    const temp = toNum(doc.temp ?? doc.temperature);
    const hum  = toNum(doc.humidity);
    const lux  = toNum(doc.max_lux ?? doc.lux_max ?? doc.lux ?? doc.illuminance);

    // 전역 sensorData에 저장
    sensorData.dataMap.set(cubeName, {
      temperature: temp,
      humidity:    hum,
      illuminance: lux,
      timestamp:   doc.timestamp_str ?? doc.timestamp ?? null
    });

    // 해당 큐브 색/라벨 업데이트
    const cube = allCubes.find(c => c.name === cubeName);
    if (cube) {
      uiManager.updateCubeColor(cube);
      uiManager.updateCubeLabels();
    }

    // 선택된 큐브 갱신
    if (!sensorData.selectedCube) sensorData.setSelectedCube(cubeName);
    else if (sensorData.selectedCube === cubeName) sensorData.updateSelectedCubeInfo(cubeName);

    // hover된 큐브라면 팝업 갱신
    if (hoverCubeName === cubeName) renderHoverPopup();

    // 선택된 큐브일 경우 이슈 메시지 갱신
    if (selectedCubeName === cubeName) fetchIssuesFor(cubeName);

    // 버튼 활성화 여부 갱신
    setSubpageButtonEnabled(!!selectedCubeName);
  }

  async function waitCubes() {  // Babylon.js 씬/큐브 준비될 때까지 대기
    while (!window._sceneRef || !allCubes.length) await new Promise(r => setTimeout(r, 100));
  }

  async function initLatest() {  // 최신 데이터 초기 로딩
    try {
      await waitCubes();  // 큐브 로딩 완료 대기
      const res = await fetch(`${API_BASE}/api/latest?dev=all`, { cache: 'no-store' });
      const rows = await res.json();
      // 여러 건이면 반복 적용
      if (Array.isArray(rows)) rows.forEach(applyDoc);
      else if (rows && rows.device_id) applyDoc(rows);

      // 초기 선택이 있으면 이슈 한 번 표시
      if (selectedCubeName) fetchIssuesFor(selectedCubeName);
    } catch (e) {
      console.warn("initLatest failed:", e);
    }
  }

  let pollTimer = null;
  function startPollingLatest(intervalMs = 5000) {  // 일정 간격으로 최신값 계속 갱신
    if (pollTimer) return; // 중복 실행 방지
    const poll = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/latest?dev=all`, { cache: 'no-store' });
        const rows = await res.json();
        if (Array.isArray(rows)) rows.forEach(applyDoc);
        else if (rows && rows.device_id) applyDoc(rows);
        if (selectedCubeName) fetchIssuesFor(selectedCubeName);  // 선택된 큐브는 이슈도 같이 업데이트
      } catch (e) {
        console.warn("[POLL] latest fetch error", e);
      }
    };
    poll(); // 즉시 한 번 실행
    pollTimer = setInterval(poll, intervalMs);  // 주기적으로 반복
  }

  await initLatest();  // 초기 데이터 불러오기

  // 아직 선택된 큐브 없으면 첫 번째 큐브 자동 선택
  if (!sensorData.selectedCube) {
    const keys = Array.from(sensorData.dataMap.keys());
    if (keys.length) sensorData.setSelectedCube(keys[0]);
  }
  startPollingLatest(5000);  // 5초마다 최신 데이터 폴링 시작

})();  // mongoBridge 즉시 실행 끝
