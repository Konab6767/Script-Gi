// noclip.js — Noclip (voo livre sem colisao)
//
// Derivado de genshin-menu-noclip.c + genshin-menu-noclip.js (GenshinMenu-Local).
//
// Hook: VCHumanoidMove state update (0xac2f8b0)
//   onEnter: salva args[0] (move component)
//   onLeave: le posicao atual, le input WASD+Space+Ctrl, le angulos de camera,
//            calcula nova posicao, chama set_position + set_velocity(zero).
//
// Ponteiros:
//   owner    = *(move+0x28)
//   fsm      = *(move+0x698)
//   movState = *(fsm+0xc8)
//   body     = *(movState+0x68)       — Rigidbody, usado para zerar velocidade
//
// Funcoes nativas:
//   get_camera   0x13e7c850  void(Vec3*)                  — camera euler angles
//   set_position 0x8d9a970   void(entity, Vec3*, u8, ptr) — seta posicao absoluta
//   set_velocity 0x12d7f40   void(rigidbody, Vec3*)       — zera velocidade fisica
//   get_current  0x13e54720  ptr()                        — avatar atual
//   get_entity   0x131f9c40  ptr(u32, ptr)                — entidade por runtimeId
//   is_host      0x131fcc70  u8(ptr, ptr)                 — e o host local?
//
// Controles: WASD / Setas = horizontal, Space = sobe, Ctrl-esq = desce
//
// RPC:
//   noclip.on()         — ativa
//   noclip.off()        — desativa
//   noclip.speed(n)     — define velocidade em m/s (padrao 10)
//   noclip.status()     — estado atual

'use strict';

var SPEED_DEFAULT = 10.0;
var PI_180        = 0.0174532925199433;

var base = Process.getModuleByName('GenshinImpact.exe').base;
var user = Process.getModuleByName('user32.dll');

// Funcoes nativas
var getCurrent  = new NativeFunction(base.add(0x13e54720), 'pointer', []);
var getEntity   = new NativeFunction(base.add(0x131f9c40), 'pointer', ['uint32', 'pointer']);
var isHost      = new NativeFunction(base.add(0x131fcc70), 'uint8',   ['pointer', 'pointer']);
var getCamera   = new NativeFunction(base.add(0x13e7c850), 'void',    ['pointer']);
var setPosition = new NativeFunction(base.add(0x8d9a970),  'void',    ['pointer', 'pointer', 'uint8', 'pointer']);
var setVelocity = new NativeFunction(base.add(0x12d7f40),  'void',    ['pointer', 'pointer']);
var keyState    = new NativeFunction(user.getExportByName('GetAsyncKeyState'), 'int16', ['int']);

// Estado
var _active      = true;
var _speed       = SPEED_DEFAULT;
var _anchorX     = 0, _anchorY = 0, _anchorZ = 0;
var _anchorValid = false;
var _ownerToken  = null;
var _lastMs      = 0;

// Buffers reutilizaveis
var _camBuf  = Memory.alloc(12);  // Vec3 camera angles
var _posBuf  = Memory.alloc(12);  // Vec3 entity position (leitura via vtable)
var _tgtBuf  = Memory.alloc(12);  // Vec3 target position
var _zeroBuf = Memory.alloc(12);  // Vec3 zero para set_velocity
_zeroBuf.writeFloat(0); _zeroBuf.add(4).writeFloat(0); _zeroBuf.add(8).writeFloat(0);

// Cache de NativeFunction de posicao por vtable method pointer
var _posFnCache = {};

function readPos(entity) {
    try {
        var vtable = entity.readPointer();
        var fnPtr  = vtable.add(0x388).readPointer();
        var key    = fnPtr.toString();
        if (!_posFnCache[key]) {
            _posFnCache[key] = new NativeFunction(fnPtr, 'pointer', ['pointer', 'pointer', 'pointer']);
        }
        _posBuf.writeFloat(0); _posBuf.add(4).writeFloat(0); _posBuf.add(8).writeFloat(0);
        _posFnCache[key](_posBuf, entity, ptr(0));
        var x = _posBuf.readFloat(), y = _posBuf.add(4).readFloat(), z = _posBuf.add(8).readFloat();
        if (!isFinite(x) || Math.abs(x) > 1e6) return null;
        return { x: x, y: y, z: z };
    } catch (e) { return null; }
}

function down(k) {
    return (keyState(k) & 0x8000) !== 0;
}

// ── Hook ─────────────────────────────────────────────────────────────────────

Interceptor.attach(base.add(0xac2f8b0), {
    onEnter: function (args) {
        this._move = args[0];
    },

    onLeave: function () {
        if (!_active) return;
        try {
            var move = this._move;
            if (!move || move.isNull()) return;

            // Owner entity
            var owner = move.add(0x28).readPointer();
            if (!owner || owner.isNull()) return;
            if (owner.add(0x490).readU32() !== 1) return;  // somente avatar
            if (!owner.add(0x380).readU8()) return;         // deve estar ativo

            // Validacao de identidade
            var id = owner.add(0x3d4).readU32();
            if (!id) return;
            if (getEntity(id, ptr(0)).compare(owner) !== 0) return;
            if (!isHost(owner, ptr(0))) return;
            if (getCurrent().compare(owner) !== 0) return;

            // Rigidbody para zerar velocidade
            var fsm = move.add(0x698).readPointer();
            if (!fsm || fsm.isNull()) return;
            var movState = fsm.add(0xc8).readPointer();
            if (!movState || movState.isNull()) return;
            var body = movState.add(0x68).readPointer();
            if (!body || body.isNull()) return;

            // Posicao atual
            var cur = readPos(owner);
            if (!cur) return;

            // Delta time
            var now = Date.now();
            var dt  = _lastMs ? Math.min((now - _lastMs) / 1000.0, 0.1) : 0;
            _lastMs = now;

            // Reinicia ancora se o owner mudou ou primeira execucao
            if (!_anchorValid || !_ownerToken || _ownerToken.compare(owner) !== 0) {
                _anchorX = cur.x; _anchorY = cur.y; _anchorZ = cur.z;
                _anchorValid = true;
                _ownerToken  = owner;
                dt = 0;
            }

            // Rebase se o jogo moveu o player longe da ancora (ex: teleporte)
            var ddx = cur.x - _anchorX, ddy = cur.y - _anchorY, ddz = cur.z - _anchorZ;
            if (ddx * ddx + ddy * ddy + ddz * ddz > 2500) {
                _anchorX = cur.x; _anchorY = cur.y; _anchorZ = cur.z;
                dt = 0;
            }

            // Input (WASD + setas, Space = sobe, Ctrl-esq = desce)
            var fwd  = (down(0x57) || down(0x26) ? 1 : 0) - (down(0x53) || down(0x28) ? 1 : 0);
            var side = (down(0x44) || down(0x27) ? 1 : 0) - (down(0x41) || down(0x25) ? 1 : 0);
            var vert = (down(0x20) ? 1 : 0) - (down(0xa2) ? 1 : 0);

            var dx = 0, dy = 0, dz = 0;
            if (fwd || side) {
                // Angulos de camera: angles.x = pitch, angles.y = yaw (em graus)
                getCamera(_camBuf);
                var yaw   = _camBuf.add(4).readFloat() * PI_180;
                var pitch = _camBuf.readFloat() * PI_180;
                var sy = Math.sin(yaw),  cy = Math.cos(yaw);
                var sp = Math.sin(pitch), cp = Math.cos(pitch);
                dx = fwd * sy * cp + side * cy;
                dy = -fwd * sp;
                dz = fwd * cy * cp - side * sy;
            }
            dy += vert;

            // Normaliza vetor de direcao
            var norm = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (norm > 1) { dx /= norm; dy /= norm; dz /= norm; }

            // Avanca ancora
            _anchorX += dx * _speed * dt;
            _anchorY += dy * _speed * dt;
            _anchorZ += dz * _speed * dt;

            // Escreve destino e aplica
            _tgtBuf.writeFloat(_anchorX);
            _tgtBuf.add(4).writeFloat(_anchorY);
            _tgtBuf.add(8).writeFloat(_anchorZ);

            setPosition(owner, _tgtBuf, 0, ptr(0));
            setVelocity(body, _zeroBuf);
        } catch (e) {}
    }
});

// ── RPC ──────────────────────────────────────────────────────────────────────

rpc.exports = {
    on: function () {
        _active = true;
        console.log('[Noclip] ON');
    },
    off: function () {
        _active = false;
        _anchorValid = false;
        console.log('[Noclip] OFF');
    },
    speed: function (s) {
        _speed = Number(s) || SPEED_DEFAULT;
        console.log('[Noclip] Speed: ' + _speed + ' m/s');
    },
    status: function () {
        return { active: _active, speed: _speed + ' m/s' };
    }
};

console.log('[Noclip] Carregado. Speed: ' + _speed + ' m/s  (WASD+Setas / Space / Ctrl-esq)');
