// pickup.js — Auto Pickup com scan de cena e range configuravel
//
// Mecanismo (derivado de autoloot-legacy.c):
//   scanScene() — le o dicionario de entidades da cena a cada 500ms e adiciona
//                 todos os itens (type != 1) a fila _items.
//                 Dicionario: *(*(*(root+0xa2e0)+0x110)+0x30)
//                 Cada entry (24 bytes): hash[0] key[8] entity*[16]
//
//   add hook  (0xa3ef1e0) onEnter  — captura itens recem-adicionados na cena.
//   tick hook (0xa3f1790) onLeave  — le posicao do avatar e de cada item,
//                                    chama pickup nativo para itens dentro do range.
//
// Pickup nativo:
//   meta   = *(base + 0x59c7330)              // MethodInfo
//   fn     = *(meta)                           // funcao
//   module = *(*(base + 0x586b480) + 0xb5a0)  // ItemModule
//   call:  fn(module, runtimeId, meta)
//
// Posicao: entity->vtable[0x388/8](Vec3*, entity, 0)  — Unity world space
//
// Baus (chests):
//   Entidade com type (entity+0x490) == 0x1a (26) e' a categoria "Gadget" do
//   Genshin, onde bau se encaixa (derivado de autoloot-legacy.c: kind()==2
//   mapeia configs de bau dentro dessa categoria). Abre pela MESMA funcao
//   nativa de pickup de item (fn(module, runtimeId, meta)) e MESMO range —
//   nao precisa de catalogo de config IDs porque aqui so' filtramos por tipo,
//   nao por bau especifico. Ativo por padrao (pickup.chests(false) desativa).
//
// RPC:
//   pickup.on()          — ativa
//   pickup.off()         — desativa
//   pickup.range(metros) — define range (padrao 50m)
//   pickup.chests(bool)  — liga/desliga pickup de bau (padrao: ligado)
//   pickup.status()      — estado atual

'use strict';

var RANGE_DEFAULT = 50.0;
var TYPE_AVATAR = 1;
var TYPE_GADGET = 0x1a; // chests (e outros gadgets interagiveis) ficam nessa categoria

var base       = Process.getModuleByName('GenshinImpact.exe').base;
var getCurrent = new NativeFunction(base.add(0x13e54720), 'pointer', []);

var _active   = true;
var _range    = RANGE_DEFAULT;
var _chests   = true; // abrir bau automaticamente, por padrao, no mesmo range do pickup
var _chestsOpened = 0;
var _items    = {};   // entity.toString() → NativePointer
var _lastScan = 0;

// Buffer para Vec3 (3 floats = 12 bytes)
var _posBuf = Memory.alloc(12);

// Cache de NativeFunction por endereco de vtable method (evita recriar toda tick)
var _posFnCache = {};

// --- Helpers ---

function readPos(entity) {
    try {
        var vtable = entity.readPointer();
        if (vtable.isNull()) return null;
        var methodPtr = vtable.add(0x388);
        var fn = methodPtr.readPointer();
        if (fn.isNull()) return null;
        var key = fn.toString();
        if (!_posFnCache[key]) {
            _posFnCache[key] = new NativeFunction(fn, 'pointer', ['pointer', 'pointer', 'pointer']);
        }
        _posBuf.writeFloat(0); _posBuf.add(4).writeFloat(0); _posBuf.add(8).writeFloat(0);
        _posFnCache[key](_posBuf, entity, ptr(0));
        var x = _posBuf.readFloat(), y = _posBuf.add(4).readFloat(), z = _posBuf.add(8).readFloat();
        if (!isFinite(x) || Math.abs(x) > 1e6) return null;
        return { x: x, y: y, z: z };
    } catch (e) { return null; }
}

function entityOk(entity) {
    try {
        if (!entity.add(0x3d4).readU32()) return false; // runtimeId
        var type = entity.add(0x490).readU32();
        if (type === TYPE_AVATAR) return false;
        if (type === TYPE_GADGET) {
            if (!_chests) return false; // pickup de bau desligado
            if (!entity.add(0x3ef).readU8()) return false; // gadget ainda nao pronto/interagivel
        }
        return true;
    } catch (e) { return false; }
}

function resolvePickup() {
    try {
        var meta = base.add(0x59c7330).readPointer();
        if (meta.isNull()) return null;
        var fn = meta.readPointer();
        if (fn.isNull()) return null;
        var root = base.add(0x586b480).readPointer();
        if (root.isNull()) return null;
        var module = root.add(0xb5a0).readPointer();
        if (module.isNull()) return null;
        return { fn: fn, module: module, meta: meta };
    } catch (e) { return null; }
}

// Le o dicionario de entidades da cena e preenche _items com todos os itens.
// Layout do dicionario (autoloot-legacy.c scan_scene):
//   manager = *(*(root_slot) + 0xa2e0)
//   dict    = *(manager + 0x110)
//   entries = *(dict + 0x30)
//   count   = *(U32*)(entries + 0x18)
//   entry i (24 bytes a partir de entries+0x20):
//     +0  hash  (U32) — bit31=1 significa entrada vazia/removida
//     +8  key   (U32) — runtimeId
//     +16 value (ptr) — entity pointer
function scanScene() {
    try {
        var root = base.add(0x586b480).readPointer();
        if (root.isNull()) return;
        var manager = root.add(0xa2e0).readPointer();
        if (manager.isNull()) return;
        var dict = manager.add(0x110).readPointer();
        if (dict.isNull()) return;
        var entries = dict.add(0x30).readPointer();
        if (entries.isNull()) return;
        var count = entries.add(0x18).readU32();
        if (!count || count > 16384) return;

        var base20 = entries.add(0x20);
        for (var i = 0; i < count; i++) {
            try {
                var off = i * 24;
                if (base20.add(off).readU32() & 0x80000000) continue; // tombstone
                var key    = base20.add(off + 8).readU32();
                if (!key) continue;
                var entity = base20.add(off + 16).readPointer();
                if (entity.isNull()) continue;
                var runtimeId = entity.add(0x3d4).readU32();
                var type      = entity.add(0x490).readU32();
                if (runtimeId && type !== 1) {
                    _items[entity.toString()] = entity;
                }
            } catch (e2) {}
        }
    } catch (e) {}
}

// --- Hooks ---

// Hook 1: add (0xa3ef1e0) — captura itens recem-adicionados
Interceptor.attach(base.add(0xa3ef1e0), {
    onEnter: function (args) {
        if (!_active) return;
        var entity = args[1];
        if (!entity || entity.isNull()) return;
        try {
            if (entity.add(0x3d4).readU32()) _items[entity.toString()] = entity;
        } catch (e) {}
    }
});

// Hook 2: tick (0xa3f1790) — processa fila e chama pickup nativo
var _callCache = null;

Interceptor.attach(base.add(0xa3f1790), {
    onLeave: function () {
        if (!_active) return;
        try {
            // Scan da cena a cada 500ms para capturar itens pre-existentes
            var now = Date.now();
            if (now - _lastScan > 500) {
                _lastScan = now;
                scanScene();
            }

            var keys = Object.keys(_items);
            if (!keys.length) return;

            var pickup = resolvePickup();
            if (!pickup) return;

            if (!_callCache || _callCache.fnPtr.compare(pickup.fn) !== 0) {
                _callCache = {
                    fnPtr: pickup.fn,
                    call: new NativeFunction(pickup.fn, 'void', ['pointer', 'uint32', 'pointer'])
                };
            }

            var avatar = getCurrent();
            if (!avatar || avatar.isNull()) return;
            var ppos = readPos(avatar);
            if (!ppos) return;

            var r2 = _range * _range;

            for (var i = 0; i < keys.length; i++) {
                var key    = keys[i];
                var entity = _items[key];
                try {
                    if (!entityOk(entity)) { delete _items[key]; continue; }
                    var id = entity.add(0x3d4).readU32();
                    if (!id) { delete _items[key]; continue; }
                    var isChest = entity.add(0x490).readU32() === TYPE_GADGET;
                    var epos = readPos(entity);
                    if (!epos) { delete _items[key]; continue; }
                    var dx = ppos.x - epos.x, dy = ppos.y - epos.y, dz = ppos.z - epos.z;
                    if (dx * dx + dy * dy + dz * dz > r2) continue;
                    _callCache.call(pickup.module, id, pickup.meta);
                    if (isChest) _chestsOpened++;
                    delete _items[key];
                } catch (e2) { delete _items[key]; }
            }
        } catch (e) {}
    }
});

// Hook 3: bypass de eligibilidade do sistema nativo
// Nao hookeia 0xa3ef0a0 (outside) — retval=1 la significa "fora do raio" (bloquearia)
[0xa9234b0, 0xa9240d0, 0xa923f40, 0xa3eed30, 0xa3eeec0, 0xa3f13f0].forEach(function (rva) {
    Interceptor.attach(base.add(rva), {
        onLeave: function (retval) {
            if (_active) retval.replace(ptr(1));
        }
    });
});

// --- RPC ---

rpc.exports = {
    on: function () {
        _active = true;
        console.log('[Pickup] ON');
    },
    off: function () {
        _active = false;
        console.log('[Pickup] OFF');
    },
    range: function (metros) {
        _range = Number(metros) || RANGE_DEFAULT;
        console.log('[Pickup] Range: ' + _range + 'm');
    },
    chests: function (enabled) {
        _chests = !!enabled;
        console.log('[Pickup] Baus: ' + (_chests ? 'ON' : 'OFF'));
    },
    status: function () {
        return {
            active: _active,
            range: _range + 'm',
            queued: Object.keys(_items).length,
            chests: _chests,
            chestsOpened: _chestsOpened
        };
    }
};

console.log('[Pickup] Carregado. Range: ' + _range + 'm. Baus: ' + (_chests ? 'ON' : 'OFF') + ' (mesmo range).');
