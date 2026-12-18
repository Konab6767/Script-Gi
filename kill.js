'use strict';

var RADIUS = 105;   // metros — soh mata dentro desse raio
var DEST_X = 1000000.0;  // destino impossivel que mata o mob

var base       = Process.getModuleByName('GenshinImpact.exe').base;
var getCurrent = new NativeFunction(base.add(0xFD2ADD0), 'pointer', []);

var _active = true;
var _pid    = 0;
var _px = 0, _py = 0, _pz = 0;
var _kills  = 0;

(function initPid() {
    try {
        var avatar = getCurrent();
        if (avatar && !avatar.isNull()) {
            _pid = avatar.add(0x3cc).readU32();  // runtimeId: 0x3d4→0x3cc em 7.3
        }
    } catch (ex) {}
})();

// ── Hook MoveSyncTask ────────────────────────────────────────────────────────
Interceptor.attach(base.add(0xef82460), {
    onEnter: function (args) {
        try {
            var plugin = args[0];
            var e = plugin.add(0x28).readPointer().add(0x28).readPointer(); // cadeia nao verificada em 7.3
            if (!e || e.isNull()) return;

            var id      = e.add(0x3cc).readU32();  // runtimeId: 0x3d4→0x3cc em 7.3
            if (!id) return;
            var typeNum = e.add(0x490).readU32();  // 1=avatar 2=monster (nao mudou)

            var x = plugin.add(0x40).readFloat();  // XYZ: 0x248/24c/250→0x40/44/48 em 7.3
            var y = plugin.add(0x44).readFloat();
            var z = plugin.add(0x48).readFloat();

            if (id === _pid) {
                _px = x; _py = y; _pz = z;
                if (!_pid) _pid = id;
                return;
            }

            if (!_active || typeNum !== 2) return;
            if (!_px && !_py && !_pz) return;

            var dx = x - _px, dy = y - _py, dz = z - _pz;
            var dist2 = dx * dx + dy * dy + dz * dz;
            if (dist2 > RADIUS * RADIUS) return;

            plugin.add(0x40).writeFloat(DEST_X);  // write X: 0x248→0x40 em 7.3
            _kills++;
        } catch (ex) {}
    }
});

// ── Controles ────────────────────────────────────────────────────────────────
function on() {
    _active = true;
    _kills  = 0;
    console.log('[Kill] ATIVO — raio ' + RADIUS + 'm  destX=' + DEST_X);
}

function off() {
    _active = false;
    console.log('[Kill] DESATIVADO — ' + _kills + ' kills realizados');
    _kills  = 0;
}

function status() {
    return {
        active: _active,
        pid:    _pid,
        player: { x: _px, y: _py, z: _pz },
        kills:  _kills,
        radius: RADIUS
    };
}

rpc.exports = { on: on, off: off, status: status };

console.log('[Kill] Carregado. ATIVO por padrao. Raio=' + RADIUS + 'm');
console.log('[Kill] rpc.exports.off() para desativar.');