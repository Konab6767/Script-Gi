'use strict';

var base = Process.getModuleByName('GenshinImpact.exe').base;

// RVAs from dump
// DO_APP_FUNC(0x19BE38F0, System.Void, UnityEngine_Application_set_targetFrameRate, (int32_t param0))
// DO_APP_FUNC(0x19BE38E0, System.Int32,  UnityEngine_Application_get_targetFrameRate, ())
// DO_APP_FUNC(0x19C1C730, System.Void, UnityEngine_QualitySettings_set_vSyncCount, (int32_t param0))
var _setFR  = new NativeFunction(base.add(0x19BE38F0), 'void', ['int']);
var _getFR  = new NativeFunction(base.add(0x19BE38E0), 'int',  []);
var _setVS  = new NativeFunction(base.add(0x19C1C730), 'void', ['int']);

var _active    = false;
var _targetFPS = 120;
var _guard     = false;   // prevent hook re-entry when we call _setFR directly
var _hook      = null;

function applyFPS(fps) {
    _guard = true;
    try { _setVS(0); } catch(e) {}
    try { _setFR(fps); } catch(e) {}
    _guard = false;
}

function restoreDefault() {
    _guard = true;
    try { _setVS(1); } catch(e) {}
    try { _setFR(60); } catch(e) {}
    _guard = false;
}

rpc.exports = {
    on: function() {
        _active = true;
        applyFPS(_targetFPS);

        // Intercept every game attempt to recap FPS
        if (!_hook) {
            _hook = Interceptor.attach(base.add(0x19BE38F0), {
                onEnter: function(args) {
                    if (_active && !_guard) {
                        args[0] = ptr(_targetFPS);
                    }
                }
            });
        }
    },

    off: function() {
        _active = false;
        restoreDefault();
    },

    setFps: function(fps) {
        _targetFPS = parseInt(fps) || 120;
        if (_active) applyFPS(_targetFPS);
    },

    status: function() {
        var cur = -1;
        try { cur = _getFR(); } catch(e) {}
        return { active: _active, targetFPS: _targetFPS, currentFPS: cur };
    }
};
