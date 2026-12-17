// kill.js — Kill Aura (Instant Death)
//
// Tecnica: hook em MoveSyncTask (0x8e7b810).
// Quando o hook dispara para um MONSTER dentro do raio:
//   plugin+0x248 (destinoX) = 1.000.000
// O jogo move o mob para fora dos limites e o mata instantaneamente.
// Mesma logica do KillAura.cpp legado do projeto de referencia.
//
// So precisa de 2 RVAs:
//   0x8e7b810  MoveSyncTask (hook)
//   0x13e54720 getCurrent() -> player entity para obter o pid
//
// RPC: kill.on() / kill.off() / kill.status()

'use strict';

var RADIUS = 105;   // metros — soh mata dentro desse raio
var DEST_X = 1000000.0;  // destino impossivel que mata o mob

var base       = Process.getModuleByName('GenshinImpact.exe').base;
var getCurrent = new NativeFunction(base.add(0xFD2ADD0), 'pointer', []);

var _active = true;
var _pid    = 0;
var _px = 0, _py = 0, _pz = 0;  // posicao do player (game world)
var _kills  = 0;

// Captura o pid do player no load
(function initPid() {
    try {
        var avatar = getCurrent();
        if (avatar && !avatar.isNull()) {
            _pid = avatar.add(0x3d4).readU32();
        }
    } catch (ex) {}
})();

// ── Hook MoveSyncTask ────────────────────────────────────────────────────────
Interceptor.attach(base.add(0xef82460), {  //(0x8e7b810), {
    onEnter: function (args) {
        try {
            var plugin = args[0];
            var e = plugin.add(0x28).readPointer().add(0x28).readPointer();
            if (!e || e.isNull()) return;

            var id      = e.add(0x3d4).readU32();
            if (!id) return;
            var typeNum = e.add(0x490).readU32();  // 1=avatar 2=monster

            var x = plugin.add(0x248).readFloat();
            var y = plugin.add(0x24c).readFloat();
            var z = plugin.add(0x250).readFloat();

            if (id === _pid) {
                // Atualiza posicao do player
                _px = x; _py = y; _pz = z;

                // Tenta capturar pid caso estivesse 0
                if (!_pid) _pid = id;
                return;
            }

            if (!_active || typeNum !== 2) return;
            if (!_px && !_py && !_pz) return;  // player ainda nao capturado

            // Verifica distancia — soh mata mobs proximos
            var dx = x - _px, dy = y - _py, dz = z - _pz;
            var dist2 = dx * dx + dy * dy + dz * dz;
            if (dist2 > RADIUS * RADIUS) return;

            // Mata: envia destinoX para 1.000.000
            // O jogo detecta a posicao impossivel e mata o mob instantaneamente
            plugin.add(0x248).writeFloat(DEST_X);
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
