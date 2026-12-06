// Shows the "viewer names are masked" notice on Bilibili channels when the
// signed-in user has not linked a Bilibili login. Without one, Bilibili's
// chat hides viewer names (e.g. 明***), so name-based conditions can't match.
(function () {
    'use strict';
    let linked = null; // null = unknown, true/false once /bilibili/status answers

    function apply() {
        document.querySelectorAll('.bili-login-notice').forEach((el) => {
            if (el.id === 'confirmBiliNotice') return; // shown per selected channel
            el.hidden = linked !== false;
        });
    }

    async function check() {
        if (!document.querySelector('.bili-login-notice')) return;
        try {
            const res = await fetch('/api/bilibili/status', { credentials: 'include' });
            if (!res.ok) return;
            const data = await res.json();
            linked = !!data.connected;
            apply();
        } catch (_) { /* leave notices hidden */ }
    }

    window.biliLoginNotice = {
        showForConfirm(platform) {
            const el = document.getElementById('confirmBiliNotice');
            if (el) el.hidden = !(platform === 'bilibili' && linked === false);
        },
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
    else check();
})();
