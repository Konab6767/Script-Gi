// DumbEnmies.js — Desativa IA de monstros
//
// Derivado de dumb-enemies-runtime.c (GenshinMenu-Local).
// 4 gates bloqueiam o ciclo de AI de qualquer entidade do tipo 2 (monster).
//
//   GATE 1 — aiScheduling   (0xb04cfd0)   void(self, float, method)
//             owner = *(self+0x28)
//             replaceFast + NativeCallback — bloqueia o tick completo da AI.
//
//   GATE 2 — aiModules      (0x13999ce0)  void(self, float, method)
//             owner = *(*(self+0x18)+0x68)
//             replaceFast + NativeCallback — bloqueia o modulo de AI.
//
//   GATE 3 — targetSelection (0xb05b100)  entity*(self, int, method)
//             owner = *(self+0x28)
//             onLeave retval.replace(ptr(0)) — monstro nao encontra alvo.
//
//   GATE 4 — attackEvents   (0xe4e8290)   bool(self, event, method)
//             event+0x24 deve ser 22 (attack), owner via getEntity(event+0x10)
//             onLeave retval.replace(ptr(1)) — evento consumido sem dano.
//
// Identificacao de monstro: entity+0x490 == 2 (kind monster)
//
// RPC: de.on() / de.off() / de.status()

'use strict';

var base      = Process.getModuleByName('GenshinImpact.exe').base;
var getEntity = new NativeFunction(base.add(0x131f9c40), 'pointer', ['uint32', 'pointer']);

var _active = true;

function isMonster(entity) {
    if (!entity || entity.isNull()) return false;
    try {
        return entity.add(0x490).readU32() === 2;
    } catch (e) { return false; }
}

// ── GATE 1: aiScheduling ─────────────────────────────────────────────────────
// void(self, float delta, method)  |  owner = *(self+0x28)
// replaceFast necessario: attach nao consegue cancelar uma funcao void.

var _origAiSched = null;
var _callAiSched = null;

var _cbAiSched = new NativeCallback(function (self, delta, method) {
    if (_active) {
        try {
            var owner = self.add(0x28).readPointer();
            if (isMonster(owner)) return; // bloqueia tick
        } catch (e) {}
    }
    if (!_callAiSched && _origAiSched) {
        _callAiSched = new NativeFunction(_origAiSched, 'void', ['pointer', 'float', 'pointer']);
    }
    if (_callAiSched) _callAiSched(self, delta, method);
}, 'void', ['pointer', 'float', 'pointer']);

_origAiSched = Interceptor.replaceFast(base.add(0xb04cfd0), _cbAiSched);

// ── GATE 2: aiModules ─────────────────────────────────────────────────────────
// void(self, float delta, method)  |  owner = *(*(self+0x18)+0x68)
// replaceFast necessario pelo mesmo motivo.

var _origAiMod = null;
var _callAiMod = null;

var _cbAiMod = new NativeCallback(function (self, delta, method) {
    if (_active) {
        try {
            var link = self.add(0x18).readPointer();
            if (!link.isNull()) {
                var owner = link.add(0x68).readPointer();
                if (isMonster(owner)) return; // bloqueia modulo
            }
        } catch (e) {}
    }
    if (!_callAiMod && _origAiMod) {
        _callAiMod = new NativeFunction(_origAiMod, 'void', ['pointer', 'float', 'pointer']);
    }
    if (_callAiMod) _callAiMod(self, delta, method);
}, 'void', ['pointer', 'float', 'pointer']);

_origAiMod = Interceptor.replaceFast(base.add(0x13999ce0), _cbAiMod);

// ── GATE 3: targetSelection ──────────────────────────────────────────────────
// entity*(self, int relation, method)  |  owner = *(self+0x28)
// attach suficiente: substitui o retval por null para monstros.

Interceptor.attach(base.add(0xb05b100), {
    onEnter: function (args) {
        this._self = args[0];
    },
    onLeave: function (retval) {
        if (!_active) return;
        try {
            var owner = this._self.add(0x28).readPointer();
            if (isMonster(owner)) retval.replace(ptr(0)); // sem alvo
        } catch (e) {}
    }
});

// ── GATE 4: attackEvents ─────────────────────────────────────────────────────
// bool(self, event, method)
// Filtra apenas attack events (event+0x24 == 22).
// Owner: getEntity(*(U32*)(event+0x10))
// attach suficiente: retval=1 consome o evento sem propagar o ataque.

Interceptor.attach(base.add(0xe4e8290), {
    onEnter: function (args) {
        this._event = args[1];
    },
    onLeave: function (retval) {
        if (!_active) return;
        try {
            var ev = this._event;
            if (!ev || ev.isNull()) return;
            if (ev.add(0x24).readU32() !== 22) return; // somente attack events
            var id = ev.add(0x10).readU32();
            if (!id) return;
            var owner = getEntity(id, ptr(0));
            if (isMonster(owner)) retval.replace(ptr(1)); // consome ataque
        } catch (e) {}
    }
});

Interceptor.flush();

// ── RPC ──────────────────────────────────────────────────────────────────────

rpc.exports = {
    on: function () {
        _active = true;
        console.log('[DumbEnmies] ON');
    },
    off: function () {
        _active = false;
        console.log('[DumbEnmies] OFF');
    },
    status: function () {
        return { active: _active };
    }
};

console.log('[DumbEnmies] Carregado. IA de monstros bloqueada (gates 1-4).');
