// Resources dropdown in the top header: hover (mouse), click/tap, and keyboard.
// The button carries aria-expanded; Escape closes and returns focus to the button.
(function () {
  var drops = Array.prototype.slice.call(document.querySelectorAll('[data-nav-drop]'));
  if (!drops.length) return;
  var canHover = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : { matches: false };

  function parts(drop) {
    return { btn: drop.querySelector('.nav-drop-btn'), menu: drop.querySelector('.nav-drop-menu') };
  }
  function isOpen(drop) {
    return parts(drop).btn.getAttribute('aria-expanded') === 'true';
  }
  function setOpen(drop, open) {
    var p = parts(drop);
    p.btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    p.menu.hidden = !open;
    drop.classList.toggle('is-open', open);
  }
  function closeAll(except) {
    drops.forEach(function (d) { if (d !== except && isOpen(d)) setOpen(d, false); });
  }

  drops.forEach(function (drop) {
    var p = parts(drop);
    var openedByHover = false;
    var closeTimer = null;

    function cancelClose() { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } }

    p.btn.addEventListener('click', function () {
      cancelClose();
      if (isOpen(drop) && !openedByHover) {
        setOpen(drop, false);
      } else {
        closeAll(drop);
        setOpen(drop, true);
      }
      openedByHover = false;
    });

    // Keyboard: ArrowDown on the button opens the menu and moves to the first link.
    p.btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        closeAll(drop);
        setOpen(drop, true);
        openedByHover = false;
        var first = p.menu.querySelector('a');
        if (first) first.focus();
      }
    });

    if (canHover.matches) {
      drop.addEventListener('mouseenter', function () {
        cancelClose();
        if (!isOpen(drop)) { closeAll(drop); setOpen(drop, true); openedByHover = true; }
      });
      drop.addEventListener('mouseleave', function () {
        cancelClose();
        closeTimer = setTimeout(function () {
          if (drop.contains(document.activeElement) && document.activeElement !== document.body && !openedByHover) return;
          setOpen(drop, false);
          openedByHover = false;
        }, 180);
      });
    }

    drop.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isOpen(drop)) {
        e.preventDefault();
        setOpen(drop, false);
        openedByHover = false;
        p.btn.focus();
      }
    });

    // Close when keyboard focus leaves the dropdown.
    drop.addEventListener('focusout', function (e) {
      if (e.relatedTarget && !drop.contains(e.relatedTarget)) {
        setOpen(drop, false);
        openedByHover = false;
      }
    });
  });

  document.addEventListener('click', function (e) {
    drops.forEach(function (d) { if (!d.contains(e.target) && isOpen(d)) setOpen(d, false); });
  });
  document.addEventListener('focusin', function (e) {
    drops.forEach(function (d) { if (!d.contains(e.target) && isOpen(d)) setOpen(d, false); });
  });
})();
