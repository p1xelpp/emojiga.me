(() => {
  "use strict";

  const ASSETS = "./assets/";
  const WORLD_WIDTH = 50;
  const WORLD_DEPTH = 50;
  const PLAYER_HEIGHT = 1.8;
  const PLAYER_HALF_WIDTH = 0.3;
  const ATTACKS = ["ice", "fire", "moai", "sob", "knockback", "bomb", "comet"];
  const CHEST_POSITIONS = [[0,0,8],[0,0,-8],[8,0,0],[-8,0,0],[14,0,14],[-14,0,14],[14,0,-14],[-14,0,-14],[18,0,0],[-18,0,0],[0,0,18],[0,0,-18]];
  const ATTACK_SPEED = {sob:16,moai:8,knockback:13,fire:15,bomb:12,ice:15,comet:18};
  const ATTACK_GRAVITY = {sob:18,moai:32,knockback:18,fire:18,bomb:24,ice:18,comet:24};
  const LOOT_TABLE = [["ice",40,3,6],["fire",25,2,4],["moai",15,2,3],["sob",10,1,2],["knockback",6,1,2],["bomb",3,1,1],["comet",1,1,1]];
  const serverScreen = document.querySelector("#serverScreen");
  const serverForm = document.querySelector("#serverForm");
  const serverSelect = document.querySelector("#serverSelect");
  const serverAddress = document.querySelector("#serverAddress");
  const joinButton = document.querySelector("#joinButton");
  const serverError = document.querySelector("#serverError");
  const gameScreen = document.querySelector("#gameScreen");
  const canvas = document.querySelector("#worldCanvas");
  const hotbar = document.querySelector("#hotbar");
  const healthLabel = document.querySelector("#healthLabel");
  const healthFill = document.querySelector("#healthFill");
  const chatLog = document.querySelector("#chatLog");
  const chatForm = document.querySelector("#chatForm");
  const chatInput = document.querySelector("#chatInput");
  const gl = canvas.getContext("webgl", { alpha: true, antialias: true });
  const keys = new Set();
  const camera = { position: [0, PLAYER_HEIGHT, 0], yaw: 0, pitch: -0.08 };
  const world = { blockSize: 1, blocks: new Map() };
  const textures = {};
  const remotes = new Map();
  let shadowMeshes = [];
  const ammo = Object.fromEntries(ATTACKS.map((attack) => [attack, 0]));
  const chests = [];
  const projectiles = [];
  let clientId = null;
  let socket = null;
  let shader = null;
  let worldMeshes = [];
  let remoteBuffer = null;
  let projectileBuffer = null;
  let shadowBuffer = null;
  let boxVertices = null;
  let marseyVertices = null;
  let velocityY = 0;
  let jumpWasDown = false;
  let lastFrame = 0;
  let lastPositionSend = 0;
  let connected = false;
  let attackIndex = 0;
  let attackCooldown = 0;
  let health = 100;
  let burnRemaining = 0;
  let burnTick = 0;
  let chatOpen = false;
  let boxPromise = Promise.resolve();

  const hotbarSlots = ATTACKS.map((attack, index) => {
    const slot = document.createElement("div");
    slot.className = "hotbar-slot";
    slot.innerHTML = `<span class="slot-number">${index + 1}</span><img alt="${attack}" src="${ASSETS}emojis/${attack}.png"><span class="slot-count">0</span>`;
    hotbar.append(slot);
    return slot;
  });

  function updateHUD() {
    healthLabel.textContent = `Health ${health}%`;
    healthFill.style.width = `${health}%`;
    healthFill.style.background = health <= 25 ? "#ff5d55" : health <= 55 ? "#ffc34d" : "#73ed78";
    for (const [index, attack] of ATTACKS.entries()) {
      const slot = hotbarSlots[index];
      slot.classList.toggle("selected", index === attackIndex);
      slot.querySelector(".slot-count").textContent = String(ammo[attack] || 0);
    }
  }

  function appendChat(message) {
    if (typeof message.text !== "string") return;
    const line = document.createElement("div");
    line.className = "chat-line";
    const name = typeof message.name === "string" ? message.name : `Player ${String(message.id || "").slice(0, 8)}`;
    line.textContent = `${name}: ${message.text}`;
    chatLog.append(line);
    while (chatLog.children.length > 6) chatLog.firstElementChild.remove();
  }

  function setChatOpen(open) {
    chatOpen = open;
    chatForm.hidden = !open;
    keys.clear();
    if (open) {
      document.exitPointerLock?.();
      chatInput.focus();
    } else {
      chatInput.blur();
    }
  }

  chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "chat", text }));
    chatInput.value = "";
    setChatOpen(false);
  });
  chatInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setChatOpen(false); }
  });

  function showConnectionError(message) {
    serverError.textContent = message;
    joinButton.disabled = false;
    joinButton.textContent = "Join game";
  }

  function normalizeServerAddress(value) {
    let address = value.trim();
    if (!address) throw new Error("Enter a server address.");
    if (!/^[a-z]+:\/\//i.test(address)) {
      address = `${window.location.protocol === "https:" ? "wss" : "ws"}://${address}`;
    }
    const parsed = new URL(address);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new Error("Use a WebSocket address starting with ws:// or wss://.");
    }
    return parsed.toString();
  }

  serverSelect.addEventListener("change", () => {
    if (serverSelect.value === "custom") {
      serverAddress.value = "";
      serverAddress.placeholder = "ws://your-server:27017";
      serverAddress.focus();
    } else {
      serverAddress.value = serverSelect.value;
    }
  });

  serverForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!gl) {
      showConnectionError("WebGL is unavailable in this browser.");
      return;
    }
    let url;
    try { url = normalizeServerAddress(serverAddress.value); }
    catch (error) { showConnectionError(error.message); return; }
    serverError.textContent = "";
    joinButton.disabled = true;
    joinButton.textContent = "Connecting…";
    try {
      socket = new WebSocket(url);
    } catch (error) {
      showConnectionError(error.message || "Could not start the connection.");
      return;
    }
    const timeout = window.setTimeout(() => {
      if (!connected) {
        socket?.close();
        showConnectionError("Connection timed out. Check the server address and WebSocket port.");
      }
    }, 8000);
    socket.onopen = () => socket.send(JSON.stringify({ type: "join" }));
    socket.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); }
      catch { return; }
      if (message.type === "error") {
        window.clearTimeout(timeout);
        showConnectionError(message.message || "The server rejected the connection.");
        socket.close();
        return;
      }
      if (message.type === "welcome") {
        window.clearTimeout(timeout);
        enterGame(message);
        return;
      }
      handleServerMessage(message);
    };
    socket.onerror = () => {
      if (!connected) {
        window.clearTimeout(timeout);
        showConnectionError("Could not connect. The server must be running with its WebSocket port open.");
      }
    };
    socket.onclose = () => {
      window.clearTimeout(timeout);
      keys.clear();
      document.exitPointerLock?.();
      if (connected) {
        connected = false;
        document.body.classList.remove("is-playing");
        gameScreen.hidden = true;
        serverScreen.hidden = false;
        showConnectionError("Disconnected from the server.");
      }
    };
  });

  function blockKey(position) { return position.map((value) => Number(value).toFixed(4)).join(","); }
  function normalizeTexture(value) {
    return ["gray_cube", "green_cube", "white_cube", "box"].includes(value) ? value : "gray_cube";
  }

  function loadWorld(data) {
    if (!data || !Array.isArray(data.blocks) || !Number.isFinite(Number(data.block_size)) || Number(data.block_size) <= 0) {
      throw new Error("The server sent an invalid world map.");
    }
    world.blockSize = Number(data.block_size);
    world.blocks.clear();
    for (const entry of data.blocks) {
      if (!Array.isArray(entry.position) || entry.position.length !== 3 || !entry.position.every(Number.isFinite)) continue;
      const position = entry.position.map(Number);
      world.blocks.set(blockKey(position), { position, texture: normalizeTexture(entry.texture) });
    }
    rebuildWorldMeshes();
  }

  async function enterGame(message) {
    clientId = message.id;
    await boxPromise;
    try { loadWorld(message.world); }
    catch (error) { showConnectionError(error.message); socket.close(); return; }
    remotes.clear();
    for (const player of message.players || []) updateRemote(player);
    const opened = new Set(message.opened_chests || []);
    chests.splice(0, chests.length, ...CHEST_POSITIONS.map((position, id) => ({
      id, position: [...position], opened: opened.has(id), respawn: opened.has(id) ? 20 : 0,
    })));
    for (const attack of ATTACKS) ammo[attack] = 0;
    health = 100;
    burnRemaining = 0;
    burnTick = 0;
    chatLog.replaceChildren();
    projectiles.length = 0;
    rebuildWorldMeshes();
    camera.position = [0, PLAYER_HEIGHT, 0];
    camera.yaw = 0;
    camera.pitch = -0.08;
    velocityY = 0;
    connected = true;
    updateHUD();
    serverScreen.hidden = true;
    gameScreen.hidden = false;
    document.body.classList.add("is-playing");
    resizeCanvas();
    canvas.requestPointerLock?.();
    lastPositionSend = 0;
    joinButton.disabled = false;
    joinButton.textContent = "Join game";
  }

  function updateRemote(message) {
    const id = message.id;
    const position = message.position;
    if (typeof id !== "string" || id === clientId || !Array.isArray(position) || position.length !== 3) return;
    remotes.set(id, {
      position: position.map(Number),
      rotation: (Number(message.rotation_y) || 0) * Math.PI / 180,
    });
  }

  function handleServerMessage(message) {
    switch (message.type) {
      case "player_join":
      case "player_update":
        updateRemote(message);
        break;
      case "player_leave":
        remotes.delete(message.id);
        break;
      case "attack":
        spawnProjectile(message);
        break;
      case "chest_opened":
        setChestOpened(Number(message.chest_id));
        break;
      case "chat":
        appendChat(message);
        break;
      case "player_hit":
        if (message.target_id === clientId) {
          if (message.attack === "moai") health = Math.max(0, health - 25);
          if (message.attack === "fire") { burnRemaining = 2; burnTick = 0; }
          updateHUD();
        }
        break;
      case "match_end":
        socket?.close();
        break;
      default:
        break;
    }
  }

  const vertexSource = `
    attribute vec3 aPosition;
    attribute vec3 aNormal;
    attribute vec2 aUV;
    uniform mat4 uViewProjection;
    varying vec3 vNormal;
    varying vec2 vUV;
    void main() {
      gl_Position = uViewProjection * vec4(aPosition, 1.0);
      vNormal = aNormal;
      vUV = aUV;
    }
  `;
  const fragmentSource = `
    precision mediump float;
    uniform sampler2D uTexture;
    varying vec3 vNormal;
    varying vec2 vUV;
    void main() {
      vec4 texel = texture2D(uTexture, vUV);
      float light = max(dot(normalize(vNormal), normalize(vec3(-0.35, 0.82, -0.42))), 0.28);
      gl_FragColor = vec4(texel.rgb * light, texel.a);
    }
  `;

  function compileShader(type, source) {
    const result = gl.createShader(type);
    gl.shaderSource(result, source);
    gl.compileShader(result);
    if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(result) || "Shader compilation failed");
    return result;
  }

  function makeShader() {
    const program = gl.createProgram();
    gl.attachShader(program, compileShader(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "Shader link failed");
    return {
      program,
      position: gl.getAttribLocation(program, "aPosition"),
      normal: gl.getAttribLocation(program, "aNormal"),
      uv: gl.getAttribLocation(program, "aUV"),
      viewProjection: gl.getUniformLocation(program, "uViewProjection"),
      sampler: gl.getUniformLocation(program, "uTexture"),
    };
  }

  function loadTexture(name, path, filter = gl.NEAREST) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    textures[name] = texture;
    const image = new Image();
    image.onload = () => {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      const isPowerOfTwo = (n) => (n & (n - 1)) === 0;
      const canRepeat = isPowerOfTwo(image.width) && isPowerOfTwo(image.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, canRepeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, canRepeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    };
    image.src = path;
  }

  function addFace(target, corners, normal, repeats = [1, 1]) {
    const uv = [[0,0],[repeats[0],0],[repeats[0],repeats[1]],[0,repeats[1]]];
    for (const index of [0,1,2,0,2,3]) target.push(...corners[index], ...normal, ...uv[index]);
  }

  function addCube(target, position, size, repeats = 1) {
    const [x,y,z] = position;
    const [hx,hy,hz] = size.map((value) => value / 2);
    const x0=x-hx, x1=x+hx, y0=y-hy, y1=y+hy, z0=z-hz, z1=z+hz;
    const r=[repeats,repeats];
    addFace(target,[[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1]],[0,1,0],r);
    addFace(target,[[x0,y0,z1],[x1,y0,z1],[x1,y0,z0],[x0,y0,z0]],[0,-1,0],r);
    addFace(target,[[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]],[0,0,1],r);
    addFace(target,[[x1,y0,z0],[x0,y0,z0],[x0,y1,z0],[x1,y1,z0]],[0,0,-1],r);
    addFace(target,[[x1,y0,z1],[x1,y0,z0],[x1,y1,z0],[x1,y1,z1]],[1,0,0],r);
    addFace(target,[[x0,y0,z0],[x0,y0,z1],[x0,y1,z1],[x0,y1,z0]],[-1,0,0],r);
  }

  function createMesh(texture, data) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    return { buffer, count: data.length / 8, texture };
  }

  function rebuildWorldMeshes() {
    for(const mesh of [...worldMeshes,...shadowMeshes]) gl.deleteBuffer(mesh.buffer);
    const groups = new Map();
    const boxes=[];
    const shadows=[];
    for (const block of world.blocks.values()) {
      addShadow(shadows,[
        block.position[0]+world.blockSize*0.12,
        block.position[1]-world.blockSize/2+0.008,
        block.position[2]+world.blockSize*0.14,
      ],world.blockSize*1.35,world.blockSize*0.95);
      if(block.texture==="box"&&boxVertices?.length) {
        appendModel(boxes,boxVertices,block.position,world.blockSize*4,-world.blockSize/2);
        continue;
      }
      if (!groups.has(block.texture)) groups.set(block.texture, []);
      addCube(groups.get(block.texture), block.position, [world.blockSize,world.blockSize,world.blockSize]);
    }
    const chestData=[];
    for(const chest of chests) {
      if(chest.opened) continue;
      addShadow(shadows,[chest.position[0]+0.12,chest.position[1]+0.008,chest.position[2]+0.14],1.2,0.85);
      if(boxVertices?.length) appendModel(chestData,boxVertices,chest.position,3.5,0);
      else addCube(chestData,[chest.position[0],chest.position[1]+0.45,chest.position[2]],[0.9,0.9,0.9]);
    }
    const floor=[];
    const x0=-WORLD_WIDTH/2, x1=WORLD_WIDTH/2, z0=-WORLD_DEPTH/2, z1=WORLD_DEPTH/2;
    addFace(floor,[[x0,0,z0],[x1,0,z0],[x1,0,z1],[x0,0,z1]],[0,1,0],[WORLD_WIDTH,WORLD_DEPTH]);
    worldMeshes=[createMesh("green_cube",floor), ...[...groups].map(([texture,data])=>createMesh(texture,data))];
    if(boxes.length) worldMeshes.push(createMesh("box",boxes));
    if(chestData.length) worldMeshes.push(createMesh("box",chestData));
    shadowMeshes=shadows.length?[createMesh("shadow",shadows)]:[];
  }

  function addShadow(target,position,width,depth) {
    const [x,y,z]=position;
    addFace(target,[[x-width/2,y,z-depth/2],[x+width/2,y,z-depth/2],[x+width/2,y,z+depth/2],[x-width/2,y,z+depth/2]],[0,1,0]);
  }

  function appendModel(target,vertices,position,scale,yOffset=0) {
    for(let i=0;i<vertices.length;i+=8) {
      target.push(
        position[0]+vertices[i]*scale,
        position[1]+yOffset+vertices[i+1]*scale,
        position[2]+vertices[i+2]*scale,
        vertices[i+3],vertices[i+4],vertices[i+5],vertices[i+6],vertices[i+7],
      );
    }
  }

  function parseObj(source) {
    const positions=[];
    const uvs=[];
    const normals=[];
    const result=[];
    for (const line of source.split(/\r?\n/)) {
      const fields=line.trim().split(/\s+/);
      if (fields[0]==="v") positions.push(fields.slice(1,4).map(Number));
      else if (fields[0]==="vt") uvs.push(fields.slice(1,3).map(Number));
      else if (fields[0]==="vn") normals.push(fields.slice(1,4).map(Number));
      else if (fields[0]==="f") {
        const refs=fields.slice(1).map((field)=>field.split("/").map((value)=>Number(value)));
        for (let i=1;i<refs.length-1;i++) {
          const triangle=[refs[0],refs[i],refs[i+1]];
          const p=triangle.map((ref)=>positions[ref[0]>0?ref[0]-1:positions.length+ref[0]]);
          if (p.some((value)=>!value)) continue;
          const ab=[p[1][0]-p[0][0],p[1][1]-p[0][1],p[1][2]-p[0][2]];
          const ac=[p[2][0]-p[0][0],p[2][1]-p[0][1],p[2][2]-p[0][2]];
          const faceNormal=normalize([ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]]);
          for (let vertex=0;vertex<3;vertex++) {
            const ref=triangle[vertex];
            const uv=ref[1]?uvs[ref[1]>0?ref[1]-1:uvs.length+ref[1]]:[0,0];
            const normal=ref[2]?normals[ref[2]>0?ref[2]-1:normals.length+ref[2]]:faceNormal;
            result.push(...p[vertex],...normal,...(uv||[0,0]));
          }
        }
      }
    }
    return result;
  }

  async function loadBoxModel() {
    try {
      const response=await fetch(`${ASSETS}box/box.obj`);
      if(!response.ok) throw new Error(`OBJ HTTP ${response.status}`);
      boxVertices=parseObj(await response.text());
    } catch(error) {
      console.warn("Could not load the crate model; using textured cubes instead.",error);
    }
  }

  function rollLoot() {
    const loot={};
    const total=LOOT_TABLE.reduce((sum,entry)=>sum+entry[1],0);
    for(let drop=0;drop<2+Math.floor(Math.random()*2);drop++) {
      let pick=Math.random()*total;
      const entry=LOOT_TABLE.find((item)=>((pick-=item[1])<0));
      if(!entry) continue;
      const quantity=entry[2]+Math.floor(Math.random()*(entry[3]-entry[2]+1));
      loot[entry[0]]=(loot[entry[0]]||0)+quantity;
    }
    return loot;
  }

  function setChestOpened(id) {
    const chest=chests.find((item)=>item.id===id);
    if(!chest||chest.opened) return;
    chest.opened=true;
    chest.respawn=20;
    rebuildWorldMeshes();
  }

  function openNearbyChest() {
    const chest=chests
      .filter((item)=>!item.opened)
      .map((item)=>({item,distance:Math.hypot(...item.position.map((value,index)=>value-camera.position[index]))}))
      .filter((entry)=>entry.distance<3.5)
      .sort((a,b)=>a.distance-b.distance)[0]?.item;
    if(!chest) return false;
    setChestOpened(chest.id);
    const loot=rollLoot();
    for(const [attack,quantity] of Object.entries(loot)) {
      ammo[attack]=(ammo[attack]||0)+quantity;
      projectiles.push({attack,ownerId:clientId,position:[chest.position[0],chest.position[1]+0.7,chest.position[2]],velocity:[(Math.random()-0.5)*2,3+Math.random()*2,(Math.random()-0.5)*2],age:0,decorative:true});
    }
    updateHUD();
    if(socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify({type:"chest_opened",chest_id:chest.id}));
    return true;
  }

  function spawnProjectile(message) {
    const attack=message.attack;
    const origin=message.origin;
    const direction=message.direction;
    if(!ATTACKS.includes(attack)||!Array.isArray(origin)||!Array.isArray(direction)||origin.length!==3||direction.length!==3) return;
    const unit=normalize(direction.map(Number));
    const speed=ATTACK_SPEED[attack];
    projectiles.push({
      attack,
      ownerId:message.id||clientId,
      position:origin.map(Number),
      velocity:vecScale(unit,speed),
      age:0,
      decorative:false,
    });
  }

  function throwAttack() {
    if(attackCooldown>0||health<=0) return;
    const attack=ATTACKS[attackIndex];
    if((ammo[attack]||0)<=0) return;
    ammo[attack]-=1;
    updateHUD();
    attackCooldown=0.45;
    const direction=viewDirection();
    const origin=vecAdd(camera.position,vecScale(direction,0.8));
    const message={id:clientId,attack,origin,direction};
    spawnProjectile(message);
    if(socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify({type:"attack",attack,origin,direction}));
  }

  function updateGameObjects(delta) {
    attackCooldown=Math.max(0,attackCooldown-delta);
    if (burnRemaining > 0 && health > 0) {
      burnRemaining -= delta;
      burnTick += delta;
      if (burnTick >= 1) { burnTick -= 1; health = Math.max(0, health - 5); updateHUD(); }
    }
    let chestsChanged=false;
    for(const chest of chests) {
      if(chest.opened) {
        chest.respawn=Math.max(0,chest.respawn-delta);
        if(chest.respawn===0) { chest.opened=false; chestsChanged=true; }
      }
    }
    if(chestsChanged) rebuildWorldMeshes();
    for(let i=projectiles.length-1;i>=0;i--) {
      const projectile=projectiles[i];
      projectile.age+=delta;
      projectile.velocity[1]-=ATTACK_GRAVITY[projectile.attack]*delta;
      projectile.position=vecAdd(projectile.position,vecScale(projectile.velocity,delta));
      const [x,y,z]=projectile.position;
      const hitsBlock=[...world.blocks.values()].some((block)=>
        Math.abs(block.position[0]-x)<world.blockSize/2&&
        Math.abs(block.position[1]-y)<world.blockSize/2&&
        Math.abs(block.position[2]-z)<world.blockSize/2
      );
      let hitPlayer = false;
      if (!projectile.decorative && projectile.ownerId === clientId) {
        for (const [targetId, remote] of remotes) {
          if (Math.hypot(remote.position[0] - x, remote.position[1] + 0.9 - y, remote.position[2] - z) < 0.85) {
            if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({
              type: "player_hit", target_id: targetId, attack: projectile.attack,
              direction: normalize(projectile.velocity),
            }));
            hitPlayer = true;
            break;
          }
        }
      }
      if(projectile.age>(projectile.decorative?1.1:4)||y<0||hitsBlock||hitPlayer) projectiles.splice(i,1);
    }
  }

  function makeProjectileVertices() {
    const groups=new Map();
    const right=[-Math.cos(camera.yaw),0,-Math.sin(camera.yaw)];
    const normal=viewDirection();
    for(const projectile of projectiles) {
      if(!groups.has(projectile.attack)) groups.set(projectile.attack,[]);
      const center=projectile.position;
      const size=projectile.decorative?0.48:0.68;
      const side=vecScale(right,size/2);
      const up=[0,size/2,0];
      const corners=[
        vecSub(vecSub(center,side),up),vecAdd(vecSub(center,up),side),
        vecAdd(vecAdd(center,side),up),vecAdd(vecSub(center,side),up),
      ];
      addFace(groups.get(projectile.attack),corners,normal);
    }
    return groups;
  }

  function makeDynamicShadowVertices() {
    const output=[];
    const feet=camera.position[1]-PLAYER_HEIGHT;
    const ground=groundHeightBelow(camera.position[0],camera.position[2],feet);
    if(ground!==null) addShadow(output,[camera.position[0]+0.12,ground+0.012,camera.position[2]+0.16],1.2,0.8);
    for(const remote of remotes.values()) {
      addShadow(output,[remote.position[0]+0.12,remote.position[1]+0.008,remote.position[2]+0.16],1.1,0.75);
    }
    return output;
  }

  async function loadMarsey() {
    try {
      const response=await fetch(`${ASSETS}marsey/model.obj`);
      if (!response.ok) throw new Error(`OBJ HTTP ${response.status}`);
      marseyVertices=parseObj(await response.text());
    } catch (error) {
      console.warn("Could not load Marsey avatar; using cube avatars instead.",error);
    }
  }

  function vecAdd(a,b) { return [a[0]+b[0],a[1]+b[1],a[2]+b[2]]; }
  function vecSub(a,b) { return [a[0]-b[0],a[1]-b[1],a[2]-b[2]]; }
  function vecScale(a,s) { return [a[0]*s,a[1]*s,a[2]*s]; }
  function dot(a,b) { return a[0]*b[0]+a[1]*b[1]+a[2]*b[2]; }
  function cross(a,b) { return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]; }
  function normalize(a) { const d=Math.hypot(...a)||1; return a.map((v)=>v/d); }

  function perspective(fov,aspect,near,far) {
    const f=1/Math.tan(fov/2), range=1/(near-far);
    return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,(near+far)*range,-1,0,0,2*near*far*range,0]);
  }

  function lookAt(eye,center,up) {
    const z=normalize(vecSub(eye,center));
    const x=normalize(cross(up,z));
    const y=cross(z,x);
    return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
  }

  function multiply(a,b) {
    const out=new Float32Array(16);
    for(let c=0;c<4;c++) for(let r=0;r<4;r++) out[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];
    return out;
  }

  function viewDirection() {
    const cp=Math.cos(camera.pitch);
    return normalize([-Math.sin(camera.yaw)*cp,Math.sin(camera.pitch),Math.cos(camera.yaw)*cp]);
  }

  function collidesWithBlock(x,y,z) {
    const feet=y-PLAYER_HEIGHT, top=y;
    const half=world.blockSize/2;
    for(const block of world.blocks.values()) {
      if(Math.abs(block.position[0]-x)>=half+PLAYER_HALF_WIDTH || Math.abs(block.position[2]-z)>=half+PLAYER_HALF_WIDTH) continue;
      if(feet<block.position[1]+half && top>block.position[1]-half) return true;
    }
    return false;
  }

  function groundHeightBelow(x,z,feet) {
    let height=Math.abs(x)<=WORLD_WIDTH/2&&Math.abs(z)<=WORLD_DEPTH/2?0:null;
    const half=world.blockSize/2;
    for(const block of world.blocks.values()) {
      const top=block.position[1]+half;
      if(top<=feet+0.002&&Math.abs(block.position[0]-x)<half+PLAYER_HALF_WIDTH&&Math.abs(block.position[2]-z)<half+PLAYER_HALF_WIDTH) {
        height=Math.max(height??-Infinity,top);
      }
    }
    return height;
  }

  function updatePlayer(delta) {
    const forward=[-Math.sin(camera.yaw),0,Math.cos(camera.yaw)];
    const right=[-Math.cos(camera.yaw),0,-Math.sin(camera.yaw)];
    const speed=(health>0?7:0)*delta;
    let move=[0,0,0];
    if(keys.has("w")||keys.has("ArrowUp")) move=vecAdd(move,forward);
    if(keys.has("s")||keys.has("ArrowDown")) move=vecSub(move,forward);
    if(keys.has("d")||keys.has("ArrowRight")) move=vecAdd(move,right);
    if(keys.has("a")||keys.has("ArrowLeft")) move=vecSub(move,right);
    if(Math.hypot(move[0],move[2])>0) move=vecScale(normalize([move[0],0,move[2]]),speed);
    const nextX=camera.position[0]+move[0];
    if(!collidesWithBlock(nextX,camera.position[1],camera.position[2])) camera.position[0]=nextX;
    const nextZ=camera.position[2]+move[2];
    if(!collidesWithBlock(camera.position[0],camera.position[1],nextZ)) camera.position[2]=nextZ;

    const feet=camera.position[1]-PLAYER_HEIGHT;
    const ground=groundHeightBelow(camera.position[0],camera.position[2],feet);
    const grounded=ground!==null&&feet<=ground+0.002;
    const jumpDown=keys.has(" ");
    if(grounded) {
      camera.position[1]=ground+PLAYER_HEIGHT;
      velocityY=0;
      if(jumpDown&&!jumpWasDown&&health>0) velocityY=10;
    }
    jumpWasDown=jumpDown;
    if(!grounded||velocityY>0) {
      velocityY-=25*delta;
      camera.position[1]+=velocityY*delta;
      const nextGround=groundHeightBelow(camera.position[0],camera.position[2],camera.position[1]-PLAYER_HEIGHT);
      if(velocityY<=0&&nextGround!==null&&camera.position[1]-PLAYER_HEIGHT<=nextGround) {
        camera.position[1]=nextGround+PLAYER_HEIGHT;
        velocityY=0;
      }
    }
  }

  function makeRemoteVertices() {
    const output=[];
    const scale=0.75;
    const floorOffset=1.3111*scale;
    for(const remote of remotes.values()) {
      const [px,py,pz]=remote.position;
      if(marseyVertices?.length) {
        const c=Math.cos(remote.rotation),s=Math.sin(remote.rotation);
        for(let i=0;i<marseyVertices.length;i+=8) {
          const x=marseyVertices[i], y=marseyVertices[i+1], z=marseyVertices[i+2];
          const nx=marseyVertices[i+3], ny=marseyVertices[i+4], nz=marseyVertices[i+5];
          output.push(px+scale*(x*c+z*s),py+floorOffset+scale*y,pz+scale*(-x*s+z*c),nx*c+nz*s,ny,-nx*s+nz*c,marseyVertices[i+6],marseyVertices[i+7]);
        }
      } else {
        addCube(output,[px,py+0.9,pz],[0.6,1.8,0.6]);
      }
    }
    return output;
  }

  function resizeCanvas() {
    const ratio=Math.min(window.devicePixelRatio||1,2);
    const width=Math.max(1,Math.round(window.innerWidth*ratio));
    const height=Math.max(1,Math.round(window.innerHeight*ratio));
    if(canvas.width!==width||canvas.height!==height) { canvas.width=width; canvas.height=height; }
  }

  function drawMesh(mesh,viewProjection) {
    gl.bindBuffer(gl.ARRAY_BUFFER,mesh.buffer);
    gl.enableVertexAttribArray(shader.position);
    gl.enableVertexAttribArray(shader.normal);
    gl.enableVertexAttribArray(shader.uv);
    gl.vertexAttribPointer(shader.position,3,gl.FLOAT,false,32,0);
    gl.vertexAttribPointer(shader.normal,3,gl.FLOAT,false,32,12);
    gl.vertexAttribPointer(shader.uv,2,gl.FLOAT,false,32,24);
    gl.uniformMatrix4fv(shader.viewProjection,false,viewProjection);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,textures[mesh.texture]||textures.gray_cube);
    gl.drawArrays(gl.TRIANGLES,0,mesh.count);
  }

  function draw(time) {
    const delta=Math.min((time-lastFrame)/1000||0,0.05);
    lastFrame=time;
    if(connected) {
      updatePlayer(delta);
      updateGameObjects(delta);
    }
    resizeCanvas();
    gl.viewport(0,0,canvas.width,canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    const direction=viewDirection();
    const view=lookAt(camera.position,vecAdd(camera.position,direction),[0,1,0]);
    const vp=multiply(perspective(Math.PI/3,canvas.width/canvas.height,0.1,500),view);
    gl.useProgram(shader.program);
    gl.uniform1i(shader.sampler,0);
    for(const mesh of worldMeshes) drawMesh(mesh,vp);
    const dynamicShadows=connected?makeDynamicShadowVertices():[];
    if(shadowMeshes.length||dynamicShadows.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for(const mesh of shadowMeshes) drawMesh(mesh,vp);
      if(dynamicShadows.length) {
        gl.bindBuffer(gl.ARRAY_BUFFER,shadowBuffer);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(dynamicShadows),gl.DYNAMIC_DRAW);
        drawMesh({buffer:shadowBuffer,count:dynamicShadows.length/8,texture:"shadow"},vp);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    if(connected&&remotes.size) {
      const vertices=makeRemoteVertices();
      gl.bindBuffer(gl.ARRAY_BUFFER,remoteBuffer);
      gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.DYNAMIC_DRAW);
      drawMesh({buffer:remoteBuffer,count:vertices.length/8,texture:marseyVertices?.length?"marsey":"gray_cube"},vp);
    }
    if(connected&&projectiles.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
      for(const [attack,vertices] of makeProjectileVertices()) {
        gl.bindBuffer(gl.ARRAY_BUFFER,projectileBuffer);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.DYNAMIC_DRAW);
        drawMesh({buffer:projectileBuffer,count:vertices.length/8,texture:`emoji_${attack}`},vp);
      }
      gl.disable(gl.BLEND);
    }
    if(connected&&socket?.readyState===WebSocket.OPEN&&time-lastPositionSend>100) {
      socket.send(JSON.stringify({type:"position",position:[camera.position[0],camera.position[1]-PLAYER_HEIGHT,camera.position[2]],rotation_y:camera.yaw*180/Math.PI}));
      lastPositionSend=time;
    }
    requestAnimationFrame(draw);
  }

  function startRenderer() {
    shader=makeShader();
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0,0,0,0);
    loadTexture("gray_cube",`${ASSETS}gray_cube.png`);
    loadTexture("green_cube",`${ASSETS}green_cube.png`);
    loadTexture("white_cube",`${ASSETS}white_cube.png`);
    loadTexture("box",`${ASSETS}box/box.png`);
    loadTexture("marsey",`${ASSETS}marsey/Material_baseColor.png`);
    loadTexture("shadow",`${ASSETS}shadow.png`,gl.LINEAR);
    for(const attack of ATTACKS) loadTexture(`emoji_${attack}`,`${ASSETS}emojis/${attack}.png`);
    remoteBuffer=gl.createBuffer();
    projectileBuffer=gl.createBuffer();
    shadowBuffer=gl.createBuffer();
    boxPromise=loadBoxModel();
    loadMarsey();
    requestAnimationFrame(draw);
  }

  canvas.addEventListener("mousedown",(event)=>{
    if(!connected) return;
    event.preventDefault();
    if(document.pointerLockElement!==canvas) { canvas.requestPointerLock?.(); return; }
    if(event.button===0) {
      if(!openNearbyChest()) throwAttack();
    } else if(event.button===2) {
      attackIndex=(attackIndex+1)%ATTACKS.length;
      updateHUD();
    }
  });
  canvas.addEventListener("contextmenu",(event)=>event.preventDefault());
  document.addEventListener("pointerlockchange",()=>{ if(!document.pointerLockElement) keys.clear(); });
  document.addEventListener("mousemove",(event)=>{
    if(document.pointerLockElement!==canvas) return;
    // Normal FPS look: moving right turns right; moving the mouse upward looks upward.
    camera.yaw+=event.movementX*0.0022;
    camera.pitch=Math.max(-1.35,Math.min(1.35,camera.pitch-event.movementY*0.0022));
  });
  document.addEventListener("keydown",(event)=>{
    const key=event.key.length===1?event.key.toLowerCase():event.key;
    if (connected && key === "t" && !chatOpen) { event.preventDefault(); setChatOpen(true); return; }
    if (chatOpen || document.activeElement === chatInput) return;
    keys.add(key);
    if(connected&&!event.repeat&&/^[1-7]$/.test(key)) { attackIndex=Number(key)-1; updateHUD(); }
    if(connected&&!event.repeat&&key==="e") openNearbyChest();
    if([" ","ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(key)) event.preventDefault();
  });
  document.addEventListener("keyup",(event)=>keys.delete(event.key.length===1?event.key.toLowerCase():event.key));
  window.addEventListener("blur",()=>keys.clear());

  try {
    if(!gl) throw new Error("This browser does not support WebGL.");
    startRenderer();
  } catch(error) {
    showConnectionError(error.message||"Could not start the game renderer.");
    joinButton.disabled=true;
  }
})();
