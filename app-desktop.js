// theo's day — app-desktop.js
// The computer layout. Styling is at the end of styles.css; this keeps the home
// calendar current and adds keyboard conveniences.

const desktopQuery = window.matchMedia ? window.matchMedia('(min-width: 900px)') : { matches: false };
function isDesktop(){ return desktopQuery.matches; }

function placeForScreen(){
  if (isDesktop()) renderCalendar();
}

function startDesktop(){
  document.body.dataset.tab = 'today';
  if (desktopQuery.addEventListener) desktopQuery.addEventListener('change', placeForScreen);
  placeForScreen();
  // Enter adds an aim, as it already does for tasks
  ['week','month','year'].forEach(scope => {
    const inp = document.getElementById('goalInput-' + scope);
    if (inp) inp.addEventListener('keydown', e => { if (e.key === 'Enter') addGoal(scope); });
  });
}
