/*
 * 強制さん — app.js（Phase 3、ES Modules）
 * 役割：
 *   - 画面切替（data-goto / showScreen）と URL の hash の制御（Q3）
 *   - 安全確認3項目に連動した「発令する」ボタンの制御
 *   - イベント作成フォームの入力取得・検証・エラー表示（Phase 2 の動作を維持）
 *   - 発令（Firestore への保存・更新）と、Q4 の保存状態管理（二重作成の防止）
 *   - ログイン画面・ログイン状態の表示・ログアウト
 *   - 共有URL（#event=<eventId>）の生成・解析と、閲覧画面での読み込み
 *   - Phase 4-B：閲覧画面での出欠の回答（匿名認証）と回答一覧の表示
 *
 * Firebase との通信は firebase-service.js が行う。このファイルは firebase-service.js を
 * 動的 import() で読み込む（静的 import にすると、SDK を読み込めないときにこのファイル全体が動かなくなるため。Q7）。
 * 画面に表示する文字列はすべて textContent で入れる（innerHTML は使わない）。
 */

/* ------------------------------------------------------------
 * イベントデータ
 * { title, date: "YYYY-MM-DD", time: "HH:mm", place, organizer, target, messageId, deadline, messageText }
 *   - Firestore の内容7項目＋改善13（2026-12-26）の任意2項目。ownerUid・createdAt・updatedAt・v は firebase-service.js 側で付ける。
 *   - 任意項目（place / organizer / target）の未入力は "" に統一
 *   - messageId は 1〜6 の整数（欠席者向けメッセージの定型文ID。出欠回答とは別物）。自分で入力したときは 0
 *   - deadline：出欠の回答期限 "YYYY-MM-DD"。期限なしは ""（Firestore には項目自体を保存しない）
 *   - messageText：messageId が 0 のときのお言葉の文面。定型文のときは ""（Firestore には保存しない）
 *   - freeComment：改善13 追加（2026-12-26）の自由コメント（任意・複数行。改行は "\n"）。未入力は ""（Firestore には保存しない）
 *   - target（対象者）：改善13 追加で作成画面の入力欄は廃止。Firestore の必須項目なので項目自体は残し、
 *     新規作成は ""、改善13 より前のイベントを編集するときは、保存済みの値をそのまま引き継ぐ（formTarget）
 *   - messageIncluded：2026-12-27 改善13 お言葉掲載（PM 決定 Q1〜Q6）。お言葉を閲覧画面に「掲載する」なら true、「掲載しない」なら false。
 *     新しく保存するときは必ず true／false のどちらかを保存する（Q5=5-A。Rules 候補でも新規作成では必須）。
 *     false のときは messageId・messageText を持たない（保存もしない。Q4=案A）。
 *     項目が無いのは改善13 より前のイベントだけで、従来どおり掲載する（Q1=1-A。データは読むだけでは変えない）。
 *     改善13 最終追加の messageHidden は廃止した（本番に保存されたことはない。Q6=6-A）
 *   - forceLevel：2026-12-27 強制レベル（指示 20261227-1058-kyoseisan-force-level・未公開）。'saint'（聖人）／'ordinary'（凡人）／'tyrant'（暴君）。
 *     新しく保存するときは必ず保存する。messageIncluded との組み合わせは決まっている：
 *       聖人 → messageIncluded: false（日程の決定だけ。お言葉なし）／凡人 → true・false のどちらでもよい（お言葉は任意）／暴君 → true（お言葉は必須）
 *     項目が無い旧イベントは forceLevelOf で決める（データは読むだけでは変えない）
 *     2026-12-28 リリース前修正（20261228-KYOUSEISAN-PRE-RELEASE-001・PM 正式仕様）：旧イベントの編集は暴君、新規作成は未選択（必須）、
 *     閲覧画面にもレベルを表示。編集で何も変えずに布告し直したときに書き込まないのは旧イベント（forceLevel なし）だけ（isLegacyEvent）
 * ------------------------------------------------------------ */
var currentEvent = null;
/** 編集を始めた時点のイベントデータ（保存済みの内容）。新規作成・別のイベントの読み込みでは null（2026-12-27） */
var editBaseEvent = null;

/** 入力項目の定義（基本仕様書 §6）。target は Firestore から読んだデータの検証だけに使う（作成画面に入力欄はない） */
var TEXT_FIELDS = [
  { key: 'title', label: 'イベント名', required: true, max: 50 },
  { key: 'place', label: '場所', required: false, max: 100 },
  { key: 'organizer', label: '主催者名／ニックネーム', required: false, max: 30 },
  { key: 'target', label: '対象者', required: false, max: 50 }
];
/** 作成画面にある1行の文字入力欄（改善13 追加で対象者を除いた） */
var FORM_TEXT_FIELDS = TEXT_FIELDS.filter(function (f) { return f.key !== 'target'; });
/** 検証・エラー表示の順番（作成画面の並び順） */
var FIELD_ORDER = ['title', 'date', 'time', 'deadline', 'place', 'organizer', 'freeComment', 'forceLevel', 'messageDisplay', 'messageId', 'messageText'];
/**
 * イベントデータの項目。
 * BASE_KEYS：Firestore に必ずある内容6項目。
 * messageId：お言葉の番号。2026-12-27 から「掲載しない」（messageIncluded: false）のときは持たない（それ以外は必ずある）。
 * OPTIONAL_KEYS：改善13 の任意の文字列3項目（使ったときだけ保存）。
 */
var BASE_KEYS = ['title', 'date', 'time', 'place', 'organizer', 'target'];
var MESSAGE_ID_KEY = 'messageId';
var OPTIONAL_KEYS = ['deadline', 'messageText', 'freeComment'];
/** 2026-12-27 改善13 お言葉掲載：真偽値の項目（お言葉を掲載する true／掲載しない false。旧イベントには無い） */
var FLAG_KEYS = ['messageIncluded'];
/**
 * 2026-12-27 強制レベル：保存する値 → 画面の表示名。
 * 項目が無い旧イベントのレベル（forceLevelOf）：
 *   messageIncluded も無い（改善13 より前。お言葉は必ずあった）→ 暴君（お言葉必須）として扱う。
 *   messageIncluded だけある（改善13 お言葉掲載の版。本番には未公開）→ 凡人（お言葉任意）として扱う。
 */
var FORCE_LEVEL_KEY = 'forceLevel';
var FORCE_LEVELS = { saint: '聖人', ordinary: '凡人', tyrant: '暴君' };

function isForceLevel(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FORCE_LEVELS, value);
}

/** イベントの強制レベル（保存済みの値。無ければ上の決まりで決める）。 */
function forceLevelOf(ev) {
  if (!ev) {
    return '';
  }
  if (isForceLevel(ev[FORCE_LEVEL_KEY])) {
    return ev[FORCE_LEVEL_KEY];
  }
  return typeof ev.messageIncluded === 'boolean' ? 'ordinary' : 'tyrant';
}
/** 改善13-C：お言葉を自分で入力するときの messageId と、文面の最大文字数 */
var CUSTOM_MESSAGE_ID = '0';
var MESSAGE_TEXT_MAX = 50;
/** 自由入力のお言葉に含めない文字（制御文字・書式文字・行区切り。Firestore Rules の候補と同じ考え方） */
var FORBIDDEN_TEXT_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** 改善13 追加：自由コメントの最大文字数（改行1つを1文字と数える）と、含めない文字（上と同じ。ただし改行 "\n" だけは使える） */
var FREE_COMMENT_MAX = 200;
var FORBIDDEN_COMMENT_CHARS = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/**
 * 作成画面で編集中のイベントの対象者（改善13 追加）。入力欄はないため、編集を始めたときに保存済みの値を覚えておき、
 * 保存するときにそのまま送る（旧イベントの対象者を消さない）。新規作成では ""。
 */
var formTarget = '';
var WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** 保存・読み込み・SDK 読み込み待ちのタイムアウト（Q4・G2） */
var TIMEOUT_MS = 30000;
/** 共有URLのイベントID（Firestore の自動ID：英数字20文字） */
var EVENT_ID_PATTERN = /^[A-Za-z0-9]{20}$/;

var screens = Array.prototype.slice.call(document.querySelectorAll('.screen'));
var form = document.getElementById('event-form');
var errorSummary = document.getElementById('form-error-summary');
var messageRadios = Array.prototype.slice.call(form.querySelectorAll('input[name="messageId"]'));

/** messageId → 定型文の対応表。作成画面の radio を唯一の元データとして生成する（7件目の「自分で入力する」は含めない）。 */
var MESSAGES = {};
messageRadios.forEach(function (radio) {
  if (radio.value === CUSTOM_MESSAGE_ID) {
    return;
  }
  var label = radio.closest('label');
  MESSAGES[radio.value] = label ? label.textContent.trim() : '';
});

/* 改善13（2026-12-26）：回答期限の2択と、お言葉の自由入力欄 */
var deadlineModeRadios = Array.prototype.slice.call(form.querySelectorAll('input[name="deadlineMode"]'));
var deadlineField = document.getElementById('f-deadline-field');
var messageTextField = document.getElementById('f-messageText-field');
/* お言葉の「掲載する／掲載しない」（2026-12-27 改善13 お言葉掲載：新規作成の初期値は未選択） */
var messageDisplayRadios = Array.prototype.slice.call(form.querySelectorAll('input[name="messageDisplay"]'));

function checkedValue(radios) {
  var checked = radios.filter(function (r) { return r.checked; })[0];
  return checked ? checked.value : '';
}

/* 2026-12-27 お言葉の任意化：定型文・自分で入力の選択欄（「掲載する」のときだけ表示） */
var messageSelectField = document.getElementById('f-message-select');
/* 2026-12-27 強制レベル：3択と、お言葉の欄全体・「掲載する／掲載しない」の部分 */
var forceLevelRadios = Array.prototype.slice.call(form.querySelectorAll('input[name="forceLevel"]'));
var messageDisplayGroup = document.getElementById('f-messageDisplay-group');
var messageDisplayChoices = document.getElementById('f-messageDisplay-choices');

/**
 * 「回答期限あり」のときだけ日付欄を、「自分で入力する」のときだけ文面の入力欄を表示する。
 * 2026-12-27：お言葉の選択欄は「掲載する」を選んだときだけ表示する（未選択・「掲載しない」では隠し、選択・入力を求めない）。
 * 2026-12-27 強制レベル：
 *   未選択・聖人 → お言葉の欄ごと隠す／凡人 → 「掲載する／掲載しない」を出し、「掲載する」のときだけ選択欄を出す／
 *   暴君 → 「掲載する／掲載しない」は出さず、選択欄を直接出す
 */
function updateConditionalFields() {
  deadlineField.hidden = checkedValue(deadlineModeRadios) !== 'set';
  messageTextField.hidden = checkedValue(messageRadios) !== CUSTOM_MESSAGE_ID;
  var level = checkedValue(forceLevelRadios);
  messageDisplayGroup.hidden = level !== 'ordinary' && level !== 'tyrant';
  messageDisplayChoices.hidden = level !== 'ordinary';
  messageSelectField.hidden = !(level === 'tyrant' || (level === 'ordinary' && checkedValue(messageDisplayRadios) === 'show'));
}

deadlineModeRadios.concat(messageRadios, messageDisplayRadios, forceLevelRadios).forEach(function (radio) {
  radio.addEventListener('change', updateConditionalFields);
});

/* ------------------------------------------------------------
 * 改善12-B（2026-12-22）：「主催者からのお言葉」の縦ドラムロール
 * - 選択肢は従来どおりのラジオボタン（name="messageId"）。選んだ値の読み取り（readForm）・復元（fillForm）・保存は変えない。
 * - 枠（#message-drum）の中を利用者がスクロールして止まったら、中央にいちばん近い1件を選択する（ラジオの checked を変え、change を送る）。
 * - クリック・矢印キー（ラジオ標準の操作）で選択が変わったら、その1件を中央へスクロールする。
 * - 画面の表示・幅の変化（ResizeObserver）では、選択中の1件を中央に置き直すだけで、選択は変えない。
 * ------------------------------------------------------------ */
var messageDrum = document.getElementById('message-drum');
var drumUserScroll = false;  // 利用者の操作（タッチ・ホイール・マウス）によるスクロール中か
var drumTouching = false;    // 指で枠に触れている間（離すまでは選択を確定しない）
var drumSettleTimer = null;
var drumRecenterTries = 0;   // クリック・矢印キーで選んだ後の、中央への置き直しの回数

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/** 選択中の1件を枠の中央へスクロールする（表示されていないときは何もしない）。 */
function centerCheckedMessage(smooth) {
  if (!messageDrum || messageDrum.clientHeight === 0) {
    return;
  }
  var checked = messageRadios.filter(function (r) { return r.checked; })[0];
  var item = checked && checked.closest('.choice');
  if (!item) {
    return;
  }
  var top = item.offsetTop + item.offsetHeight / 2 - messageDrum.clientHeight / 2;
  messageDrum.scrollTo({ top: top, behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' });
}

/** 枠の中央にいちばん近い選択肢のラジオボタン。 */
function nearestMessageRadio() {
  var box = messageDrum.getBoundingClientRect();
  var middle = box.top + messageDrum.clientTop + messageDrum.clientHeight / 2;
  var best = null;
  var bestDistance = Infinity;
  messageRadios.forEach(function (radio) {
    var r = radio.closest('.choice').getBoundingClientRect();
    var d = Math.abs((r.top + r.bottom) / 2 - middle);
    if (d < bestDistance) {
      bestDistance = d;
      best = radio;
    }
  });
  return best;
}

/** 選択中の1件の、枠の中央からのずれ（px）。 */
function checkedMessageOffset() {
  var checked = messageRadios.filter(function (r) { return r.checked; })[0];
  if (!checked) {
    return 0;
  }
  var box = messageDrum.getBoundingClientRect();
  var r = checked.closest('.choice').getBoundingClientRect();
  return (r.top + r.bottom) / 2 - (box.top + messageDrum.clientTop + messageDrum.clientHeight / 2);
}

/**
 * スクロールが止まったら：
 * - 利用者のスクロール（スワイプ・ホイールなど）なら、中央にいちばん近い1件を選択する。
 * - クリック・矢印キーで選んだ直後なら、選択は変えず、選択中の1件が中央からずれていれば置き直す
 *   （フォーカス移動に伴うブラウザのスクロール・スナップと重なった場合の補正。最大2回）。
 */
function settleMessageDrum() {
  if (drumSettleTimer) {
    clearTimeout(drumSettleTimer);
    drumSettleTimer = null;
  }
  if (drumTouching || messageDrum.clientHeight === 0) {
    return;
  }
  if (!drumUserScroll) {
    if (drumRecenterTries < 2 && Math.abs(checkedMessageOffset()) > 2) {
      drumRecenterTries++;
      centerCheckedMessage(true);
    }
    return;
  }
  var radio = nearestMessageRadio();
  if (radio && !radio.checked) {
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function scheduleMessageDrumSettle() {
  if (drumSettleTimer) {
    clearTimeout(drumSettleTimer);
  }
  // scrollend に対応していないブラウザ向け：スクロールが 150ms 止まったら確定する
  drumSettleTimer = setTimeout(settleMessageDrum, 150);
}

function initMessageDrum() {
  if (!messageDrum) {
    return;
  }
  var movedWhileTouching = false;
  messageDrum.addEventListener('touchstart', function () {
    drumUserScroll = true;
    drumTouching = true;
    movedWhileTouching = false;
  }, { passive: true });
  // 指を離したとき：スクロールしていたら、止まった位置で確定する（タップだけのときは、タップした選択肢の change に任せる）
  var release = function () {
    if (drumTouching) {
      drumTouching = false;
      if (movedWhileTouching) {
        scheduleMessageDrumSettle();
      }
    }
  };
  messageDrum.addEventListener('touchend', release, { passive: true });
  messageDrum.addEventListener('touchcancel', release, { passive: true });
  messageDrum.addEventListener('wheel', function () { drumUserScroll = true; }, { passive: true });
  messageDrum.addEventListener('mousedown', function () { drumUserScroll = true; });
  messageDrum.addEventListener('scroll', function () {
    if (drumTouching) {
      movedWhileTouching = true;
    }
    scheduleMessageDrumSettle();
  }, { passive: true });
  messageDrum.addEventListener('scrollend', settleMessageDrum);

  // 選択が変わったら（クリック・タップ・矢印キー、またはスクロールで止めた1件）、その1件を中央へ。
  // この後のスクロール（中央への移動・ブラウザのスナップ）では選択を変えない
  messageRadios.forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) {
        drumUserScroll = false;
        drumRecenterTries = 0;
        centerCheckedMessage(true);
      }
    });
  });

  // 作成画面の表示（hidden の解除）・画面幅の変化：選択中の1件を中央に置き直す（選択は変えない）
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(function () {
      drumUserScroll = false;
      centerCheckedMessage(false);
    }).observe(messageDrum);
  }
}

initMessageDrum();

/* ------------------------------------------------------------
 * Phase 3 の状態
 * ------------------------------------------------------------ */
var currentEventId = null;     // 保存済みイベントのID（新規作成中は null）
var currentOwnerUid = null;    // 読み込んだ・保存したイベントの ownerUid
var currentUser;               // undefined：確認中／null：未ログイン／{ uid, displayName }
var firebaseAvailable;         // undefined：読み込み中／true：成功／false：失敗
var fb = null;                 // firebase-service.js のモジュール
var firebaseReady = null;      // import() の Promise
var saveSession = null;        // 新規発令1件の保存状態（Q4。実装指示書 §8）
var sessionCounter = 0;
var updateState = null;        // 編集の更新：null／'SAVING'／'CHECKING'／'UNKNOWN'
var updateAttempt = 0;
var preparing = false;         // SDK・ログイン状態の確認待ち
var viewEventId = null;        // 閲覧画面で表示中（読み込み中）のイベントID
var viewHasError = false;      // 閲覧画面でエラーを表示中（hash を残す。Q3）
var loadAttempt = 0;
var authWaiters = [];

/* ============================================================
 * 画面切替
 * ============================================================ */

/** 見出しの文字列から document.title を決める。 */
function updateTitle(target) {
  var heading = target.querySelector('h1');
  // 閲覧画面の読み込み中・エラー表示中は、見出し（前のイベント名）が隠れているので使わない
  var text = heading && !heading.closest('[hidden]') ? heading.textContent.trim() : '';
  document.title = text === '強制さん' || text === '' ? '強制さん' : text + ' | 強制さん';
}

/**
 * 指定IDの画面だけを表示し、見出しへフォーカスを移す。
 * @param {string} id 表示する section の id
 */
function showScreen(id) {
  var target = document.getElementById(id);
  if (!target || !target.classList.contains('screen')) {
    return;
  }

  screens.forEach(function (screen) {
    screen.hidden = screen !== target;
  });

  window.scrollTo(0, 0);

  // 画面が切り替わったことを、キーボード・読み上げ利用者にも伝える
  var heading = target.querySelector('h1');
  if (heading) {
    heading.focus({ preventScroll: true });
  }
  updateTitle(target);
  updateHashForScreen(id);
  updateRobotsForScreen(id);
}

/**
 * 検索エンジン向け（2026-12-13 SEO-01）：検索対象はトップページだけにする。
 * 閲覧画面（共有URL #event=<eventId>）を表示している間だけ head に
 * <meta name="robots" content="noindex"> を置き、ほかの画面に移ったら取り除く。
 * index.html には最初から書かない（トップの初期表示を noindex にしないため）。
 */
function updateRobotsForScreen(id) {
  var meta = document.getElementById('robots-noindex');
  if (id === 'screen-view') {
    if (!meta) {
      meta = document.createElement('meta');
      meta.id = 'robots-noindex';
      meta.name = 'robots';
      meta.content = 'noindex';
      document.head.appendChild(meta);
    }
    return;
  }
  if (meta) {
    meta.remove();
  }
}

/**
 * 閲覧画面以外では hash を削除し、閲覧画面では #event=<eventId> にする（Q3）。
 * どちらも history.replaceState で行う（hashchange を起こさず、履歴も増やさない）。
 * 閲覧画面でエラーを表示している間は、開いたURLの hash をそのまま残す。
 */
function updateHashForScreen(id) {
  var base = location.pathname + location.search;
  if (id === 'screen-view') {
    if (viewHasError || !viewEventId) {
      return;
    }
    var wanted = '#event=' + viewEventId;
    if (location.hash !== wanted) {
      history.replaceState(null, '', base + wanted);
    }
    return;
  }
  if (location.hash) {
    history.replaceState(null, '', base);
  }
}

function isScreenVisible(id) {
  var el = document.getElementById(id);
  return !!el && !el.hidden;
}

/* ============================================================
 * 入力の取得・検証
 * ============================================================ */

function getInput(key) {
  return form.elements.namedItem(key);
}

/** フォームから値を読み取る（文字列は前後の空白を除去）。 */
function readForm() {
  var values = {};
  FORM_TEXT_FIELDS.forEach(function (f) {
    values[f.key] = String(getInput(f.key).value || '').trim();
  });
  // 改善13 追加：自由コメント。改行は "\n" にそろえ、前後の空白・改行だけを取り除く（途中の改行は残す）
  values.freeComment = normalizeComment(getInput('freeComment').value);
  values.date = String(getInput('date').value || '').trim();
  values.time = normalizeTime(String(getInput('time').value || '').trim());
  var checked = messageRadios.filter(function (r) { return r.checked; })[0];
  values.messageId = checked ? checked.value : '';
  // 改善13：回答期限は「回答期限あり」のときだけ、お言葉の文面は「自分で入力する」のときだけ読む（それ以外は ""）
  values.deadlineMode = checkedValue(deadlineModeRadios);
  values.deadline = values.deadlineMode === 'set' ? String(getInput('deadline').value || '').trim() : '';
  values.messageText = values.messageId === CUSTOM_MESSAGE_ID ? String(getInput('messageText').value || '').trim() : '';
  // 2026-12-27 改善13 お言葉掲載：掲載の2択（'show'／'hide'／未選択 ''）。
  // messageIncluded は「掲載する」なら true、「掲載しない」なら false、未選択なら null（検証で止める）。
  values.messageDisplay = checkedValue(messageDisplayRadios);
  values.messageIncluded = values.messageDisplay === 'show' ? true : (values.messageDisplay === 'hide' ? false : null);
  // 2026-12-27 強制レベル：聖人は必ず「掲載しない」、暴君は必ず「掲載する」。凡人だけ上の2択で決める。未選択なら null（検証で止める）
  values.forceLevel = checkedValue(forceLevelRadios);
  if (values.forceLevel === 'saint') {
    values.messageIncluded = false;
  } else if (values.forceLevel === 'tyrant') {
    values.messageIncluded = true;
  } else if (values.forceLevel !== 'ordinary') {
    values.messageIncluded = null;
  }
  // 「掲載する」以外では、お言葉の選択・文面を読まない（隠れている欄の中身は検証も保存もしない。Q4=案A）
  if (values.messageIncluded !== true) {
    values.messageId = '';
    values.messageText = '';
  }
  return values;
}

/** "HH:mm" / "HH:mm:ss" を "HH:mm" にそろえる。形式外はそのまま返す（検証でエラーにする）。 */
function normalizeTime(value) {
  var m = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d(\.\d+)?)?$/.exec(value);
  return m ? m[1] + ':' + m[2] : value;
}

/** "YYYY-MM-DD" が実在する日付か（ローカル日付として判定）。 */
function isValidDate(value) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) {
    return false;
  }
  var y = Number(m[1]);
  var mo = Number(m[2]);
  var d = Number(m[3]);
  var dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function isValidTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function isValidMessageId(value) {
  return /^[1-9]\d*$/.test(String(value)) && Object.prototype.hasOwnProperty.call(MESSAGES, String(value));
}

/** 自由入力のお言葉の文面のエラー文（問題なければ ""）。作成フォームと、Firestore から読んだデータの検証で共通に使う。 */
function messageTextError(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return '主催者からのお言葉を入力してください（定型文を使うときは、上の一覧から選んでください）。';
  }
  if (value.length > MESSAGE_TEXT_MAX) {
    return '主催者からのお言葉は' + MESSAGE_TEXT_MAX + '文字以内で入力してください（現在' + value.length + '文字）。';
  }
  if (FORBIDDEN_TEXT_CHARS.test(value)) {
    return '主催者からのお言葉に使えない文字が含まれています。';
  }
  return '';
}

/** 改善13 追加：自由コメントの入力値を整える（改行を "\n" にそろえ、前後の空白・改行を除く）。 */
function normalizeComment(raw) {
  return String(raw || '').replace(/\r\n?/g, '\n').trim();
}

/**
 * 改善13 追加：自由コメントのエラー文（問題なければ ""）。未入力（""）は問題なし。
 * 作成フォームと、Firestore から読んだデータの検証で共通に使う（保存済みのデータは "" ではなく項目自体が無い）。
 */
function freeCommentError(value) {
  if (typeof value !== 'string') {
    return '自由コメントを正しく入力してください。';
  }
  if (value.length > FREE_COMMENT_MAX) {
    return '自由コメントは' + FREE_COMMENT_MAX + '文字以内で入力してください（現在' + value.length + '文字。改行も1文字と数えます）。';
  }
  if (FORBIDDEN_COMMENT_CHARS.test(value)) {
    return '自由コメントに使えない文字（タブなど）が含まれています。';
  }
  return '';
}

/**
 * 1項目を検証し、エラー文（問題なければ ""）を返す。
 * 文字数は HTML の maxlength と同じ数え方（String.length）にそろえる。
 */
function validateField(key, values) {
  var value = values[key];

  if (key === 'date') {
    if (getInput('date').validity && getInput('date').validity.badInput) {
      return '開催日を正しく選択してください。';
    }
    if (value === '') {
      return '開催日を選択してください。';
    }
    return isValidDate(value) ? '' : '開催日を正しく選択してください。';
  }

  if (key === 'time') {
    if (getInput('time').validity && getInput('time').validity.badInput) {
      return '開催時刻を正しく選択してください。';
    }
    if (value === '') {
      return '開催時刻を選択してください。';
    }
    return isValidTime(value) ? '' : '開催時刻を正しく選択してください。';
  }

  // 2026-12-27 改善13 お言葉掲載：掲載の2択は必須（未選択では布告できない）
  // 2026-12-27 強制レベル：3択は必須。掲載の2択は凡人のときだけ必須（聖人・暴君・未選択では求めない）
  if (key === 'forceLevel') {
    return isForceLevel(value) ? '' : '強制レベル（聖人・凡人・暴君）を選んでください。';
  }
  if (key === 'messageDisplay') {
    if (values.forceLevel !== 'ordinary') {
      return '';
    }
    return value === 'show' || value === 'hide' ? '' : 'お言葉を掲載するかどうかを選んでください。';
  }

  if (key === 'messageId') {
    // 2026-12-27：「掲載する」を選んだときだけ選択を求める（未選択・「掲載しない」では求めない）
    if (values.messageIncluded !== true) {
      return '';
    }
    return isValidMessageId(value) || value === CUSTOM_MESSAGE_ID ? '' : 'メッセージを選択肢から1つ選んでください。';
  }

  // 改善13-B：回答期限（「回答期限あり」のときだけ検証。期限を過ぎた日付でも保存できる。開催日より後は不可）
  if (key === 'deadline') {
    if (values.deadlineMode !== 'set') {
      return '';
    }
    if (getInput('deadline').validity && getInput('deadline').validity.badInput) {
      return '回答期限の日付を正しく選択してください。';
    }
    if (value === '') {
      return '回答期限の日付を選択してください（期限を設けないときは「期限なし」を選んでください）。';
    }
    if (!isValidDate(value)) {
      return '回答期限の日付を正しく選択してください。';
    }
    if (isValidDate(values.date) && value > values.date) {
      return '回答期限は開催日以前の日付にしてください。';
    }
    return '';
  }

  // 改善13-C：お言葉の自由入力（「自分で入力する」のときだけ検証）
  if (key === 'messageText') {
    // 2026-12-27：「掲載する」を選んだときだけ入力を求める
    if (values.messageId !== CUSTOM_MESSAGE_ID || values.messageIncluded !== true) {
      return '';
    }
    return messageTextError(value);
  }

  // 改善13 追加：自由コメント（任意。空欄でも布告できる）
  if (key === 'freeComment') {
    return freeCommentError(value);
  }

  var def = FORM_TEXT_FIELDS.filter(function (f) { return f.key === key; })[0];
  if (!def) {
    return '';
  }
  if (def.required && value === '') {
    return def.label + 'を入力してください。';
  }
  if (value.length > def.max) {
    return def.label + 'は' + def.max + '文字以内で入力してください（現在' + value.length + '文字）。';
  }
  return '';
}

/** 全項目を検証し、[{ key, message }] を表示順で返す。 */
function validate(values) {
  var errors = [];
  FIELD_ORDER.forEach(function (key) {
    var message = validateField(key, values);
    if (message) {
      errors.push({ key: key, message: message });
    }
  });
  return errors;
}

/* ============================================================
 * エラー表示（作成フォーム）
 * ============================================================ */

/** エラー表示の対象となる入力要素（messageId・messageDisplay は radio 全部）。 */
function controlsFor(key) {
  if (key === 'messageId') {
    return messageRadios;
  }
  if (key === 'messageDisplay') {
    return messageDisplayRadios;
  }
  if (key === 'forceLevel') {
    return forceLevelRadios;
  }
  return [getInput(key)];
}

/** 各入力欄の元の aria-describedby を覚えておく（エラー解除時に戻すため）。 */
FIELD_ORDER.forEach(function (key) {
  controlsFor(key).forEach(function (el) {
    el.setAttribute('data-describedby', el.getAttribute('aria-describedby') || '');
  });
});

function setFieldError(key, message) {
  var errorEl = document.getElementById('f-' + key + '-error');
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }
  controlsFor(key).forEach(function (el) {
    var base = el.getAttribute('data-describedby');
    if (message) {
      el.setAttribute('aria-invalid', 'true');
      el.setAttribute('aria-describedby', (base ? base + ' ' : '') + 'f-' + key + '-error');
    } else {
      el.removeAttribute('aria-invalid');
      if (base) {
        el.setAttribute('aria-describedby', base);
      } else {
        el.removeAttribute('aria-describedby');
      }
    }
  });
}

function renderErrorSummary(errors) {
  while (errorSummary.firstChild) {
    errorSummary.removeChild(errorSummary.firstChild);
  }
  if (!errors.length) {
    errorSummary.hidden = true;
    return;
  }
  var title = document.createElement('p');
  title.className = 'error-summary-title';
  title.textContent = '入力内容を確認してください（' + errors.length + '件）。';
  var list = document.createElement('ul');
  errors.forEach(function (e) {
    var li = document.createElement('li');
    li.textContent = e.message;
    list.appendChild(li);
  });
  errorSummary.appendChild(title);
  errorSummary.appendChild(list);
  errorSummary.hidden = false;
}

function showErrors(errors) {
  FIELD_ORDER.forEach(function (key) {
    var hit = errors.filter(function (e) { return e.key === key; })[0];
    setFieldError(key, hit ? hit.message : '');
  });
  renderErrorSummary(errors);
}

function clearErrors() {
  showErrors([]);
}

/** 最初のエラー項目へフォーカスを移す。 */
function focusFirstError(errors) {
  if (!errors.length) {
    return;
  }
  var key = errors[0].key;
  var target;
  if (key === 'messageId') {
    target = messageRadios.filter(function (r) { return r.checked; })[0] || messageRadios[0];
  } else if (key === 'messageDisplay') {
    target = messageDisplayRadios.filter(function (r) { return r.checked; })[0] || messageDisplayRadios[0];
  } else if (key === 'forceLevel') {
    target = forceLevelRadios.filter(function (r) { return r.checked; })[0] || forceLevelRadios[0];
  } else {
    target = getInput(key);
  }
  if (target) {
    target.focus();
  }
}

// 「次へ」を一度押した後は、入力のたびに該当項目を検証し直してエラー表示を更新する
var hasTriedSubmit = false;

function onFieldEdited(event) {
  if (!hasTriedSubmit || !event.target || !event.target.name) {
    return;
  }
  var key = event.target.name;
  // 改善13：連動する項目もあわせて検証し直す（期限の2択・開催日 → 回答期限、お言葉の選択 → 自由入力の文面）
  // 2026-12-27：掲載する／掲載しない → お言葉の選択・自由入力の文面（「掲載しない」にしたらエラー表示を消す）
  var RELATED = { deadlineMode: ['deadline'], date: ['date', 'deadline'], messageId: ['messageId', 'messageText'], messageDisplay: ['messageDisplay', 'messageId', 'messageText'], forceLevel: ['forceLevel', 'messageDisplay', 'messageId', 'messageText'] };
  var keys = RELATED[key] || [key];
  if (keys.some(function (k) { return FIELD_ORDER.indexOf(k) === -1; })) {
    return;
  }
  var values = readForm();
  keys.forEach(function (k) {
    // 連動する項目は、すでに出しているエラーの更新・解除だけを行う（まだ触っていない欄に新しくエラーを出さない）
    var el = document.getElementById('f-' + k + '-error');
    if (k !== key && el && el.hidden) {
      return;
    }
    setFieldError(k, validateField(k, values));
  });
  // 概要は、まだエラーが残っている項目だけで作り直す
  var remaining = validate(values).filter(function (e) {
    var el = document.getElementById('f-' + e.key + '-error');
    return el && !el.hidden;
  });
  renderErrorSummary(remaining);
}

form.addEventListener('input', onFieldEdited);
form.addEventListener('change', onFieldEdited);

// Enter キーでフォームが送信（ページ再読み込み）されないようにする
form.addEventListener('submit', function (event) {
  event.preventDefault();
});

/* ============================================================
 * イベントデータの生成・表示
 * ============================================================ */

/** 検証済みの値からイベントデータを作る（データを作るのはこの関数だけ）。 */
function buildEventFromForm(values) {
  var ev = {
    title: values.title,
    date: values.date,
    time: values.time,
    place: values.place,
    organizer: values.organizer,
    // 改善13 追加：対象者の入力欄は廃止。新規は ""、旧イベントの編集では保存済みの値をそのまま引き継ぐ
    target: formTarget,
    deadline: values.deadline,
    messageText: values.messageText,
    freeComment: values.freeComment,
    // 2026-12-27 改善13 お言葉掲載：必ず true／false（未選択は検証で止めてあるので、ここには来ない）
    messageIncluded: values.messageIncluded === true,
    // 2026-12-27 強制レベル：必ず saint／ordinary／tyrant（未選択は検証で止めてある）
    forceLevel: values.forceLevel
  };
  // 「掲載しない」のときは messageId を持たない（messageText も readForm で "" にしてある。Q4=案A）
  if (ev.messageIncluded) {
    ev.messageId = Number(values.messageId);
  }
  return ev;
}

/**
 * イベントデータの写しを作る（内容6項目・messageId・任意の文字列3項目・messageIncluded）。
 * 任意の文字列3項目が無いデータ（改善13 より前に保存したイベント、または期限なし・定型文のイベント）は "" にそろえる。
 * messageId は数値のときだけ写す（「掲載しない」のイベントには無い）。
 * messageIncluded は真偽値のときだけ写す（項目が無い旧イベントは、無いまま。従来どおり掲載する）。
 */
function copyContent(ev) {
  var out = {};
  BASE_KEYS.forEach(function (key) {
    out[key] = ev[key];
  });
  if (typeof ev[MESSAGE_ID_KEY] === 'number') {
    out[MESSAGE_ID_KEY] = ev[MESSAGE_ID_KEY];
  }
  OPTIONAL_KEYS.forEach(function (key) {
    out[key] = typeof ev[key] === 'string' ? ev[key] : '';
  });
  FLAG_KEYS.forEach(function (key) {
    if (typeof ev[key] === 'boolean') {
      out[key] = ev[key];
    }
  });
  // 2026-12-27 強制レベル：正しい値のときだけ写す（項目が無い旧イベントは、無いまま）
  if (isForceLevel(ev[FORCE_LEVEL_KEY])) {
    out[FORCE_LEVEL_KEY] = ev[FORCE_LEVEL_KEY];
  }
  return out;
}

/**
 * 旧イベントか（forceLevel を持たない。改善13 より前の形・改善13 お言葉掲載の形）。
 * 2026-12-28 リリース前修正：編集で何も変えずに布告し直したときに書き込まないのは、旧イベントだけ（issueUpdate）。
 */
function isLegacyEvent(ev) {
  return !!ev && !isForceLevel(ev[FORCE_LEVEL_KEY]);
}

/** お言葉を掲載するイベントか（false のときだけ掲載しない。項目が無い旧イベントは従来どおり掲載する）。 */
function isMessageIncluded(ev) {
  return !!ev && ev.messageIncluded !== false;
}

/**
 * 内容がすべて一致するか（任意の文字列3項目は、無い場合を "" として比べる）。
 * 2026-12-27（Q1-2=1-2-A）：messageIncluded は、項目が無いこと（旧イベント）と true を同じ内容とみなす。
 * そのため、旧イベントを編集で開いて何も変えずに布告し直しても「変更なし」となり、書き込まない（issueUpdate）。
 */
function sameContent(a, b) {
  if (!a || !b) {
    return false;
  }
  var x = copyContent(a);
  var y = copyContent(b);
  return BASE_KEYS.concat([MESSAGE_ID_KEY], OPTIONAL_KEYS).every(function (key) {
    return x[key] === y[key];
  }) && isMessageIncluded(x) === isMessageIncluded(y)
    // 2026-12-27 強制レベル：forceLevel も、項目が無いときは forceLevelOf で決めたレベルとして比べる
    // （旧イベントを編集で開いて何も変えずに布告し直しても、forceLevel を付けず、書き込まない）
    && forceLevelOf(x) === forceLevelOf(y);
}

/** "2026-12-20" → "12月20日"（改善13-B：閲覧画面の「○月○日までに回答してください」用） */
function formatMonthDay(value) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  return m ? Number(m[2]) + '月' + Number(m[3]) + '日' : '';
}

/** "2026-12-20" → "2026年12月20日（日）"（UTCではなくローカル日付として扱う） */
function formatDate(value) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) {
    return value;
  }
  var y = Number(m[1]);
  var mo = Number(m[2]);
  var d = Number(m[3]);
  var dt = new Date(y, mo - 1, d);
  return y + '年' + mo + '月' + d + '日（' + WEEKDAYS[dt.getDay()] + '）';
}

/** 確認・完了・閲覧画面の data-field / data-row にイベントデータを反映する。 */
function renderEvent(ev) {
  var display = {
    title: ev.title,
    date: formatDate(ev.date),
    time: ev.time,
    datetime: formatDate(ev.date) + ' ' + ev.time,
    place: ev.place,
    organizer: ev.organizer,
    target: ev.target,
    // 改善13-C：messageId が 0 のときは、自分で入力した文面を表示する（textContent で入れるので HTML としては解釈されない）
    message: String(ev.messageId) === CUSTOM_MESSAGE_ID ? (ev.messageText || '') : (MESSAGES[String(ev.messageId)] || ''),
    // 改善13-B：回答期限（確認・完了画面は年月日と曜日、閲覧画面は「○月○日」）。期限なしの行は data-row で隠れる
    deadlineFull: ev.deadline ? formatDate(ev.deadline) : '',
    deadlineShort: formatMonthDay(ev.deadline),
    // 改善13 追加：自由コメント（改行は CSS の white-space: pre-wrap で表示。未入力の行・枠は data-row で隠れる）
    freeComment: typeof ev.freeComment === 'string' ? ev.freeComment : '',
    // 2026-12-27 強制レベル：確認・完了画面の表示名（聖人／凡人／暴君）。2026-12-28 から閲覧画面（#view-force-level）にも同じ名前を出す
    forceLevel: FORCE_LEVELS[forceLevelOf(ev)] || ''
  };

  Array.prototype.forEach.call(document.querySelectorAll('[data-field]'), function (el) {
    var key = el.getAttribute('data-field');
    el.textContent = Object.prototype.hasOwnProperty.call(display, key) ? display[key] : '';
  });

  // 任意項目が未入力（空文字）の行は表示しない
  Array.prototype.forEach.call(document.querySelectorAll('[data-row]'), function (row) {
    var key = row.getAttribute('data-row');
    row.hidden = !ev[key];
  });

  // 2026-12-27 改善13 お言葉掲載（Q3=3-B）：確認・完了画面の「主催者からのお言葉」の行は、「掲載しない」のときは行ごと出さない
  // （「掲載しない」の行も置かない。どの画面にもお言葉の欄を出さない）
  var messageIncluded = isMessageIncluded(ev);
  Array.prototype.forEach.call(document.querySelectorAll('[data-message-row]'), function (row) {
    row.hidden = !messageIncluded;
  });

  // 2026-12-13 改善11-A：閲覧画面の「イベント情報」カードは、場所・主催者・対象者がすべて未入力なら
  // カード全体を非表示にする（見出しだけが残らないようにする）。1項目でも入力があれば表示する。
  // 確認・完了画面のカードは対象外（従来どおり）。
  var viewEventInfo = document.getElementById('view-event-info');
  if (viewEventInfo) {
    viewEventInfo.hidden = !(ev.place || ev.organizer || ev.target);
  }

  // 2026-12-26 改善13 最終追加：閲覧画面の「自由コメント＋主催者からのお言葉」カード。
  // お言葉は messageIncluded が false のときだけ表示しない（項目が無い旧イベントは表示。2026-12-27）。
  // 両方あるときだけ区切り線を入れ、片方だけなら区切り線なし、両方ないときはカードごと非表示にする。
  var messageCard = document.getElementById('view-message-card');
  if (messageCard) {
    var hasComment = typeof ev.freeComment === 'string' && ev.freeComment !== '';
    var showMessage = messageIncluded && display.message !== '';
    document.getElementById('view-message-comment').hidden = !hasComment;
    document.getElementById('view-message-heading').hidden = !showMessage;
    document.getElementById('view-message-text').hidden = !showMessage;
    document.getElementById('view-message-sep').hidden = !(hasComment && showMessage);
    messageCard.hidden = !(hasComment || showMessage);
  }
}

/** イベントデータをフォームに戻す（編集時）。 */
function fillForm(ev) {
  form.reset();
  FORM_TEXT_FIELDS.forEach(function (f) {
    getInput(f.key).value = ev[f.key] || '';
  });
  // 改善13 追加：対象者（入力欄なし）は覚えておいて保存時に引き継ぐ。自由コメントは入力欄に戻す
  formTarget = typeof ev.target === 'string' ? ev.target : '';
  getInput('freeComment').value = typeof ev.freeComment === 'string' ? ev.freeComment : '';
  getInput('date').value = ev.date || '';
  getInput('time').value = ev.time || '';
  messageRadios.forEach(function (r) {
    r.checked = r.value === String(ev.messageId);
  });
  // 改善13：回答期限の2択・日付、お言葉の自由入力の文面を戻す
  var hasDeadline = !!ev.deadline;
  deadlineModeRadios.forEach(function (r) {
    r.checked = r.value === (hasDeadline ? 'set' : 'none');
  });
  getInput('deadline').value = ev.deadline || '';
  getInput('messageText').value = String(ev.messageId) === CUSTOM_MESSAGE_ID ? (ev.messageText || '') : '';
  // 2026-12-27 改善13 お言葉掲載：掲載設定を戻す。false なら「掲載しない」（お言葉の選択は未選択のまま。保存していないため）。
  // true と、項目が無い旧イベント（Q1=1-A）は「掲載する」に印を付ける
  // 2026-12-27 強制レベル：レベルを戻す（旧イベントは forceLevelOf のレベル）。「掲載する／掲載しない」の印は凡人のときだけ付ける
  var level = forceLevelOf(ev);
  forceLevelRadios.forEach(function (r) {
    r.checked = r.value === level;
  });
  messageDisplayRadios.forEach(function (r) {
    r.checked = level === 'ordinary' && r.value === (isMessageIncluded(ev) ? 'show' : 'hide');
  });
  updateConditionalFields();
  hasTriedSubmit = false;
  clearErrors();
}

/**
 * Firestore から読んだデータを検証する（フォームに依存しない）。
 * 11項目の過不足、型、文字数、空白だけのイベント名、日付・時刻、messageId、ownerUid、v を確認する。
 */
var STORED_KEYS = BASE_KEYS.concat(['ownerUid', 'createdAt', 'updatedAt', 'v']);

function isTimestampLike(value) {
  return !!value && typeof value === 'object' && typeof value.toMillis === 'function';
}

/**
 * 改善13（2026-12-26）：11項目は必ずあり、任意3項目（deadline・messageText・改善13 追加の freeComment）は有っても無くてもよい。それ以外の項目は認めない。
 *   - deadline があるときは実在する日付 "YYYY-MM-DD"（開催日との前後は確認しない。保存済みのデータは表示を優先する）
 *   - messageText があるときは messageId が 0（自由入力）で、文面は空白だけでなく 50 文字以内・禁止文字なし
 *   - messageText が無いときは messageId が定型文の 1〜6
 *   - messageIncluded（2026-12-27 改善13 お言葉掲載）があるときは真偽値。
 *     false のときは messageId・messageText を持たない。true・項目なし（旧イベント）のときは上の2つの条件のとおり messageId がある
 *   - messageHidden（改善13 最終追加の旧案。廃止）は認めない
 * 改善13 より前に保存したイベント（11項目）は、従来どおり読み込める。
 */
function validateStoredEvent(data) {
  if (!data || typeof data !== 'object') {
    return false;
  }
  var keys = Object.keys(data);
  if (!keys.every(function (key) {
    return STORED_KEYS.indexOf(key) !== -1 || key === MESSAGE_ID_KEY || OPTIONAL_KEYS.indexOf(key) !== -1 || FLAG_KEYS.indexOf(key) !== -1 || key === FORCE_LEVEL_KEY;
  })) {
    return false;
  }
  if (!STORED_KEYS.every(function (key) { return Object.prototype.hasOwnProperty.call(data, key); })) {
    return false;
  }
  var has = function (key) { return Object.prototype.hasOwnProperty.call(data, key); };
  if (has('messageIncluded') && typeof data.messageIncluded !== 'boolean') {
    return false;
  }
  // 2026-12-27 強制レベル：forceLevel があるときは3つの値のどれかで、messageIncluded も必ずあり、組み合わせが合っている
  // （聖人 → false、暴君 → true、凡人 → どちらでもよい）。項目が無い旧イベントは従来どおり
  if (has(FORCE_LEVEL_KEY)) {
    if (!isForceLevel(data[FORCE_LEVEL_KEY]) || typeof data.messageIncluded !== 'boolean') {
      return false;
    }
    if ((data[FORCE_LEVEL_KEY] === 'saint' && data.messageIncluded !== false)
      || (data[FORCE_LEVEL_KEY] === 'tyrant' && data.messageIncluded !== true)) {
      return false;
    }
  }
  if (has('deadline') && !(typeof data.deadline === 'string' && isValidDate(data.deadline))) {
    return false;
  }
  var messageOk;
  if (data.messageIncluded === false) {
    // 「掲載しない」：お言葉の番号・文面は持たない（Q4=案A）
    messageOk = !has('messageId') && !has('messageText');
  } else {
    messageOk = has('messageText')
      ? data.messageId === 0 && messageTextError(data.messageText) === ''
      : typeof data.messageId === 'number' && Number.isInteger(data.messageId) && isValidMessageId(data.messageId);
  }
  if (!messageOk) {
    return false;
  }
  // 改善13 追加：freeComment があるときは、空白・改行だけではない 200 文字以内の文字列（改行以外の禁止文字なし）
  if (has('freeComment') && !(typeof data.freeComment === 'string' && data.freeComment.trim() !== '' && freeCommentError(data.freeComment) === '')) {
    return false;
  }
  var textOk = TEXT_FIELDS.every(function (f) {
    var value = data[f.key];
    if (typeof value !== 'string' || value.length > f.max) {
      return false;
    }
    return !f.required || value.trim() !== '';
  });
  return textOk
    && typeof data.date === 'string' && isValidDate(data.date)
    && typeof data.time === 'string' && isValidTime(data.time)
    && typeof data.ownerUid === 'string' && data.ownerUid !== ''
    && isTimestampLike(data.createdAt)
    && isTimestampLike(data.updatedAt)
    && data.v === 1;
}

/* ============================================================
 * 状態・エラー表示
 * ============================================================ */

var confirmStatus = document.getElementById('confirm-status');
var viewStatus = document.getElementById('view-status');
var loginStatus = document.getElementById('login-status');
var doneStatus = document.getElementById('done-status');

var MESSAGE_TEXT = {
  'popup-blocked': 'ログイン画面を開けませんでした。ポップアップを許可して、もう一度お試しください。',
  'cancelled': 'ログインはキャンセルされました。',
  'unauthorized-domain': 'このページからはログインできません。（開発者向け：承認済みドメインの設定を確認）',
  'network': '通信できませんでした。接続を確認して、もう一度お試しください。',
  'permission': 'この操作を行う権限がありません。',
  'owner-mismatch': '最初に布告を始めたGoogleアカウントでログインしてください。別のアカウントでは、このイベントの布告を続けられません。',
  'not-found': 'イベントが見つかりません。URLが正しいか確認してください。',
  'invalid-id': 'URLが正しくありません。共有されたURLをもう一度確認してください。',
  'invalid-data': 'イベントのデータを正しく読み込めませんでした。',
  'unavailable': '現在、ログイン・布告・イベントの表示が利用できません。通信環境を確認して、ページを再読み込みしてください。',
  'timeout': '通信に時間がかかっています。「状態を確認する」を押してください。',
  'not-yet': 'まだ保存を確認できません。しばらくしてから「状態を確認する」を押してください。',
  'late-done': '保存が完了したようです。「状態を確認する」を押してください。',
  'resource-exhausted': '現在混み合っているため利用できません。時間をおいてお試しください。',
  'other': '問題が発生しました。時間をおいてもう一度お試しください。'
};

function messageFor(kind) {
  return MESSAGE_TEXT[kind] || MESSAGE_TEXT.other;
}

/** エラーを console に出す（コードと概要だけ。ユーザー情報・トークンは出さない）。 */
function logError(where, err) {
  console.warn('[強制さん] ' + where + ':', (err && err.kind) || 'error', (err && err.code) || '');
}

/**
 * 状態表示を更新する。
 * @param {HTMLElement} el 状態表示の要素
 * @param {'info'|'error'|null} kind null なら非表示
 * @param {string} text 表示する文
 * @param {Array<{label: string, onClick: Function}>} [actions] 状態表示の中に置くボタン
 * @param {string} [note] 補足（小さい文字）
 */
function setStatus(el, kind, text, actions, note) {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  if (!kind) {
    el.hidden = true;
    el.classList.remove('is-error');
    return;
  }
  var p = document.createElement('p');
  p.className = 'op-status-text';
  p.textContent = text;
  if (kind === 'error') {
    p.setAttribute('role', 'alert');
  }
  el.appendChild(p);
  if (note) {
    var small = document.createElement('p');
    small.className = 'op-status-note';
    small.textContent = note;
    el.appendChild(small);
  }
  if (actions && actions.length) {
    var box = document.createElement('div');
    box.className = 'op-status-actions';
    actions.forEach(function (action) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-secondary';
      button.textContent = action.label;
      button.addEventListener('click', action.onClick);
      box.appendChild(button);
    });
    el.appendChild(box);
  }
  el.classList.toggle('is-error', kind === 'error');
  el.hidden = false;
}

/** 「ページを再読み込みする」ボタン（SDK の読み込み失敗時。Q7・G2） */
var RELOAD_ACTION = {
  label: 'ページを再読み込みする',
  onClick: function () {
    location.reload();
  }
};
var RELOAD_NOTE = '再読み込みすると、入力内容は消えます。';

var CHECK_ACTION = {
  label: '状態を確認する',
  onClick: function () {
    onCheckStateClick();
  }
};

/* ============================================================
 * 安全確認3項目と「発令する」ボタン
 * ============================================================ */
var checks = Array.prototype.slice.call(document.querySelectorAll('.safety-check'));
var issueButton = document.getElementById('btn-issue');
var backButton = document.getElementById('btn-back-to-create');
var status = document.getElementById('safety-status');

/** 保存・確認の処理中か（処理中は「発令する」「戻って修正する」を押せない）。 */
function isBusy() {
  if (preparing) {
    return true;
  }
  if (saveSession && ['CREATING', 'CHECKING', 'UPDATING'].indexOf(saveSession.state) !== -1) {
    return true;
  }
  return updateState === 'SAVING' || updateState === 'CHECKING';
}

function updateIssueButton() {
  var remaining = checks.filter(function (c) { return !c.checked; }).length;
  var ready = remaining === 0;
  var busy = isBusy();

  issueButton.disabled = !ready || busy;
  backButton.disabled = busy;
  status.textContent = ready
    ? '3項目すべて確認済みです。布告できます。'
    : 'あと' + remaining + '項目の確認が必要です。';
  status.classList.toggle('is-ready', ready);
}

/** 確認画面へ移るたびに、安全確認をすべて未チェックに戻す。 */
function resetSafetyChecks() {
  checks.forEach(function (c) {
    c.checked = false;
  });
  updateIssueButton();
}

checks.forEach(function (c) {
  c.addEventListener('change', updateIssueButton);
});
updateIssueButton();

function allSafetyChecked() {
  return checks.length > 0 && checks.every(function (c) { return c.checked; });
}

/* ------------------------------------------------------------
 * 安全確認の一時的な引き継ぎ（2026-12-12 改善01）
 * 未ログインで3項目すべて確認して「発令する」を押した場合だけ、確認済みの記録を作り、
 * Google ログインに成功したら、確認をやり直させずにそのまま発令へ進む。
 *   - 記録はこのページの変数（メモリ）だけに置く。sessionStorage・localStorage・URL には書かない。
 *     ログインはポップアップ方式でページが切り替わらないため、メモリで足りる。
 *     メモリなら、再読み込み・新しいタブ・タブの複製・別のブラウザには引き継がれない。
 *   - 確認した時点のイベント内容（currentEvent のオブジェクトそのもの）とイベントIDに結びつける。内容が変われば無効。
 *   - 有効期限は10分。ログインに成功して使った時点で消す。ログインの失敗・キャンセルでは消さない（再試行できる）。
 *   - 「確認画面に戻る」・新規作成・編集・内容確認のやり直し・他の画面への移動では消す。
 *   - ログイン後の発令は、通常と同じ issueEvent()（ログイン状態・所有者の確認、Firestore Rules による権限確認）を通る。
 * ------------------------------------------------------------ */
var SAFETY_ACK_TTL_MS = 10 * 60 * 1000;
var safetyAck = null;   // { event, eventId, expiresAt }

function saveSafetyAck() {
  safetyAck = allSafetyChecked() && currentEvent
    ? { event: currentEvent, eventId: currentEventId, expiresAt: Date.now() + SAFETY_ACK_TTL_MS }
    : null;
}

function clearSafetyAck() {
  safetyAck = null;
}

/** 引き継ぎの記録が今のイベントに対して有効なら true を返し、記録を消す（1回だけ使える）。 */
function takeSafetyAck() {
  var ack = safetyAck;
  safetyAck = null;
  return !!ack && !!currentEvent && ack.event === currentEvent && ack.eventId === currentEventId && Date.now() <= ack.expiresAt;
}

/** 確認画面に入るときの状態表示（結果不明のときは、その案内を出し直す）。 */
function renderConfirmStatusOnEnter() {
  if (saveSession && saveSession.state === 'UNKNOWN') {
    setStatus(confirmStatus, 'info', saveSession.lastMessage || messageFor('timeout'), [CHECK_ACTION]);
  } else if (!saveSession && updateState === 'UNKNOWN') {
    setStatus(confirmStatus, 'info', messageFor('timeout'), [CHECK_ACTION]);
  } else {
    setStatus(confirmStatus, null);
  }
}

/* ============================================================
 * Firebase の読み込み（Q7）とログイン状態
 * ============================================================ */

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * Promise を最長 ms ミリ秒待つ。結果は { ok, value } / { ok: false, error } / { timeout: true }。
 * 元の処理は止めない（Firestore には中断の API がない）。結果が出たらタイマーを解除する。
 */
function withTimeout(promise, ms) {
  var timer = null;
  var timeout = new Promise(function (resolve) {
    timer = setTimeout(function () {
      resolve({ timeout: true });
    }, ms);
  });
  var settled = promise.then(function (value) {
    return { ok: true, value: value };
  }, function (error) {
    return { ok: false, error: error };
  });
  return Promise.race([settled, timeout]).then(function (result) {
    clearTimeout(timer);
    return result;
  });
}

/** firebase-service.js の読み込みを最長30秒待つ。使えるなら true。 */
function withFirebase() {
  if (firebaseAvailable === true) {
    return Promise.resolve(true);
  }
  if (firebaseAvailable === false || !firebaseReady) {
    return Promise.resolve(false);
  }
  return withTimeout(firebaseReady, TIMEOUT_MS).then(function (result) {
    if (result.timeout) {
      // 30秒を超えた場合は、読み込み失敗と同じ扱いにする（以後は待たずに再読み込みを案内する。Q7）
      firebaseAvailable = false;
      return false;
    }
    return !!(result.ok && result.value);
  });
}

/** ログイン状態が確定する（undefined でなくなる）のを最長30秒待つ。 */
function waitForAuth() {
  if (currentUser !== undefined) {
    return Promise.resolve(true);
  }
  var wait = new Promise(function (resolve) {
    authWaiters.push(resolve);
  });
  return withTimeout(wait, TIMEOUT_MS).then(function (result) {
    return !!result.ok;
  });
}

function onAuthChanged(user) {
  currentUser = user;
  var waiters = authWaiters;
  authWaiters = [];
  waiters.forEach(function (resolve) {
    resolve(true);
  });
  renderAuthState();
}

var accountBox = document.getElementById('account');
var accountName = document.getElementById('account-name');
var ownerCard = document.getElementById('owner-card');
var doneOwnerNote = document.getElementById('done-owner-note');

/** ヘッダーのアカウント表示と、閲覧画面の「主催者の方へ」カードを、ログイン状態に合わせる。 */
function renderAuthState() {
  if (currentUser) {
    // 表示名のみ（メールアドレス・写真は表示しない。Q1）
    accountName.textContent = currentUser.displayName || 'Googleアカウントでログイン中';
    accountBox.hidden = false;
  } else {
    accountName.textContent = '';
    accountBox.hidden = true;
  }
  var isOwner = !!(currentUser && currentOwnerUid && currentUser.uid === currentOwnerUid);
  ownerCard.hidden = !(isOwner && viewEventId && !viewHasError && viewEventId === currentEventId);
  doneOwnerNote.hidden = !(currentUser && currentOwnerUid && currentUser.uid !== currentOwnerUid);
}

/* ============================================================
 * 発令（保存・更新）— Q4 の状態管理（実装指示書 §8）
 *
 * 不変条件：
 *   - 同じIDへの新規作成は「サーバーに存在しないことが分かっている（knownAbsent）」かつ
 *     「送信中の新規作成がない（inflight === null）」ときだけ送る。タイムアウトは結果不明として扱う。
 *   - 最初の保存を始めたユーザーの UID（saveSession.ownerUid）を固定する。別UIDでは作成・更新を送らない。
 *   - 古い処理（前の記録・前の回）の結果で、新しいイベントの状態や画面を変えない（sid・attempt の確認）。
 * ============================================================ */

/** 書き込まれていないことが確実なエラー */
var DEFINITE_KINDS = ['permission', 'resource-exhausted', 'invalid-argument', 'not-signed-in', 'owner-mismatch'];

function isDefinite(error) {
  return !!error && DEFINITE_KINDS.indexOf(error.kind) !== -1;
}

function isCurrent(s, attempt) {
  return s === saveSession && attempt === s.attempt;
}

function setSessionState(s, state, kind, text, actions) {
  s.state = state;
  s.lastMessage = text;
  updateIssueButton();
  if (kind !== undefined && isScreenVisible('screen-confirm')) {
    setStatus(confirmStatus, kind, text, actions);
  }
}

/** 「発令する」 */
function issueEvent() {
  // 安全確認3項目がそろっていなければ発令しない（ボタンの無効化に加えた二重の確認）
  if (isBusy() || !currentEvent || !allSafetyChecked()) {
    return;
  }
  preparing = true;
  updateIssueButton();
  setStatus(confirmStatus, 'info', '準備しています…');

  withFirebase().then(function (ok) {
    if (!ok) {
      preparing = false;
      updateIssueButton();
      setStatus(confirmStatus, 'error', messageFor('unavailable'), [RELOAD_ACTION], RELOAD_NOTE);
      return null;
    }
    if (currentUser === undefined) {
      setStatus(confirmStatus, 'info', 'ログイン状態を確認しています…');
    }
    return waitForAuth().then(function (known) {
      preparing = false;
      updateIssueButton();
      if (!known) {
        setStatus(confirmStatus, 'error', messageFor('network'));
        return;
      }
      if (!currentUser) {
        saveSafetyAck();   // 3項目確認済みの記録（ログイン成功後に1回だけ使う）
        showLogin();
        return;
      }
      if (currentEventId === null) {
        issueNew();
      } else {
        issueUpdate();
      }
    });
  });
}

/* ---------- 新規発令 ---------- */

function issueNew() {
  if (!saveSession) {
    saveSession = {
      sid: ++sessionCounter,
      eventId: fb.reserveEventId(),   // 通信せずにIDを確保（Q4）
      ownerUid: currentUser.uid,      // 最初の保存を始めたユーザーの UID を固定
      state: 'IDLE',
      inflight: null,
      knownAbsent: true,
      attempt: 0,
      sentContent: null,
      lastMessage: ''
    };
  }
  var s = saveSession;
  if (s.state === 'UNKNOWN') {
    // 結果不明の間は新規作成を重ねず、必ず先にサーバーの状態を確認する
    checkState(s);
  } else if (s.state === 'IDLE' || s.state === 'ABSENT_FAILED') {
    sendCreate(s);
  }
}

/** 作成を送る。条件（8-3）を満たさない場合は送らずに状態確認へ。 */
function sendCreate(s) {
  if (s.inflight || !s.knownAbsent) {
    checkState(s);
    return;
  }
  // ここから先で送らずに戻る場合、サーバーに存在しないことは分かっている（knownAbsent）。
  // 状態確認（CHECKING）から呼ばれた場合も、処理中のまま残らないよう ABSENT_FAILED に戻す。
  var idleState = s.state === 'IDLE' ? 'IDLE' : 'ABSENT_FAILED';
  if (!currentUser) {
    setSessionState(s, idleState);
    showLogin();
    return;
  }
  if (currentUser.uid !== s.ownerUid) {
    setSessionState(s, idleState, 'error', messageFor('owner-mismatch'));
    return;
  }
  if (navigator.onLine === false) {
    setSessionState(s, idleState, 'error', messageFor('network'));
    return;
  }

  var attempt = ++s.attempt;
  var content = copyContent(currentEvent);
  var p = fb.createEvent(s.eventId, content, s.ownerUid);
  s.inflight = p;
  s.knownAbsent = false;
  s.sentContent = content;
  setSessionState(s, 'CREATING', 'info', '保存しています…');

  // サーバーの状態の記録（sid・attempt を確かめずに行う。画面は、今の記録で結果不明のときの案内だけ変える）
  p.then(function () {
    if (s.inflight === p) {
      s.inflight = null;
    }
    if (s === saveSession && s.state === 'UNKNOWN') {
      setSessionState(s, 'UNKNOWN', 'info', messageFor('late-done'), [CHECK_ACTION]);
    }
  }, function (error) {
    if (s.inflight === p) {
      s.inflight = null;
    }
    if (isDefinite(error)) {
      s.knownAbsent = true;
    }
  });

  withTimeout(p, TIMEOUT_MS).then(function (result) {
    if (!isCurrent(s, attempt)) {
      return; // 古い結果は画面・状態に反映しない
    }
    if (result.ok) {
      finish(s);
      return;
    }
    if (result.timeout) {
      setSessionState(s, 'UNKNOWN', 'info', messageFor('timeout'), [CHECK_ACTION]);
      return;
    }
    handleCreateError(s, result.error);
  });
}

function handleCreateError(s, error) {
  logError('createEvent', error);
  var kind = error && error.kind;
  if (kind === 'permission') {
    // 書き込まれていないことは確実。念のため状態確認を1回行い、保存済みでなければ権限エラーを表示する
    s.state = 'ABSENT_FAILED';
    checkState(s, { afterPermission: true });
    return;
  }
  if (kind === 'not-signed-in') {
    setSessionState(s, 'ABSENT_FAILED');
    showLogin();
    return;
  }
  if (kind === 'owner-mismatch' || kind === 'resource-exhausted' || kind === 'invalid-argument') {
    setSessionState(s, 'ABSENT_FAILED', 'error', messageFor(kind === 'invalid-argument' ? 'other' : kind));
    return;
  }
  if (kind === 'network') {
    setSessionState(s, 'UNKNOWN', 'error', messageFor('network'), [CHECK_ACTION]);
    return;
  }
  setSessionState(s, 'UNKNOWN', 'error', messageFor('other'), [CHECK_ACTION]);
}

/** サーバーから直接読んで保存状態を確認する（読み込みだけ。別アカウントでも行ってよい）。 */
function checkState(s, options) {
  var afterPermission = !!(options && options.afterPermission);
  var attempt = ++s.attempt;
  setSessionState(s, 'CHECKING', 'info', '状態を確認しています…');

  withTimeout(fb.checkEventSaved(s.eventId, s.ownerUid), TIMEOUT_MS).then(function (result) {
    if (!isCurrent(s, attempt)) {
      return;
    }
    if (result.timeout) {
      setSessionState(s, 'UNKNOWN', 'info', messageFor('timeout'), [CHECK_ACTION]);
      return;
    }
    if (!result.ok) {
      logError('checkEventSaved', result.error);
      var kind = result.error && result.error.kind === 'network' ? 'network' : 'other';
      setSessionState(s, 'UNKNOWN', 'error', messageFor(kind), [CHECK_ACTION]);
      return;
    }
    var r = result.value;
    if (r.status === 'saved') {
      // サーバー上の ownerUid は固定した ownerUid と一致している（checkEventSaved で確認済み）
      if (sameContent(r.data, currentEvent)) {
        finish(s); // 内容が完全に一致する場合だけ、書き込みなしで完了（共有URLを表示）
      } else {
        sendUpdateToLatest(s);
      }
      return;
    }
    if (r.status === 'not-saved') {
      if (s.inflight) {
        // 送信中の作成がある間は、後で届く可能性があるので作成を送らない
        setSessionState(s, 'UNKNOWN', 'info', messageFor('not-yet'), [CHECK_ACTION]);
        return;
      }
      s.knownAbsent = true;
      if (afterPermission) {
        setSessionState(s, 'ABSENT_FAILED', 'error', messageFor('permission'));
        return;
      }
      sendCreate(s); // 同じIDで再送
      return;
    }
    // not-mine：自動IDでは事実上起きない。記録を破棄し、次の発令で新しいIDを確保する
    saveSession = null;
    updateIssueButton();
    setStatus(confirmStatus, 'error', messageFor('other'));
  });
}

/** 保存済みのドキュメントを、修正後の内容にそろえる（同じIDの更新）。 */
function sendUpdateToLatest(s) {
  if (!currentUser) {
    setSessionState(s, 'UNKNOWN');
    showLogin();
    return;
  }
  if (currentUser.uid !== s.ownerUid) {
    setSessionState(s, 'UNKNOWN', 'error', messageFor('owner-mismatch'), [CHECK_ACTION]);
    return;
  }
  var attempt = ++s.attempt;
  setSessionState(s, 'UPDATING', 'info', '保存しています…');
  withTimeout(fb.updateEvent(s.eventId, copyContent(currentEvent), s.ownerUid), TIMEOUT_MS).then(function (result) {
    if (!isCurrent(s, attempt)) {
      return;
    }
    if (result.ok) {
      finish(s);
      return;
    }
    if (result.timeout) {
      setSessionState(s, 'UNKNOWN', 'info', messageFor('timeout'), [CHECK_ACTION]);
      return;
    }
    logError('updateEvent', result.error);
    var kind = result.error && result.error.kind;
    if (kind === 'not-signed-in') {
      setSessionState(s, 'UNKNOWN');
      showLogin();
      return;
    }
    var known = ['network', 'permission', 'owner-mismatch'].indexOf(kind) !== -1 ? kind : 'other';
    setSessionState(s, 'UNKNOWN', 'error', messageFor(known), [CHECK_ACTION]);
  });
}

/** 保存完了。完了画面へ移るのはこの関数だけ。 */
function finish(s) {
  if (s !== saveSession) {
    return;
  }
  currentEventId = s.eventId;
  currentOwnerUid = s.ownerUid; // 所有者は最初の保存時の UID のまま（変更しない）
  saveSession = null;
  updateIssueButton();
  setStatus(confirmStatus, null);
  showDone();
}

/* ---------- 編集の更新 ---------- */

function issueUpdate() {
  if (updateState === 'UNKNOWN') {
    checkUpdate();
    return;
  }
  // 2026-12-27 改善13 お言葉掲載（Q1-2=1-2-A）：編集で内容が実質的に変わっていなければ書き込まない
  // （旧イベントを開いて何も変えずに布告し直しても、messageIncluded を付けず、updatedAt も変えない）
  // 2026-12-28 リリース前修正（20261228-KYOUSEISAN-PRE-RELEASE-001）：この「書き込まない」は旧イベント（forceLevel が無い）だけに限る。
  // forceLevel があるイベントは、何も変えなくても従来（改善13 より前）どおり書き込む（updatedAt が新しくなる）
  if (editBaseEvent && isLegacyEvent(editBaseEvent) && sameContent(editBaseEvent, currentEvent)) {
    currentEvent = editBaseEvent;
    setStatus(confirmStatus, null);
    showDone();
    return;
  }
  sendUpdate();
}

function sendUpdate() {
  if (currentUser.uid !== currentOwnerUid) {
    setStatus(confirmStatus, 'error', messageFor('owner-mismatch'));
    return;
  }
  if (navigator.onLine === false) {
    setStatus(confirmStatus, 'error', messageFor('network'));
    return;
  }
  var attempt = ++updateAttempt;
  updateState = 'SAVING';
  updateIssueButton();
  setStatus(confirmStatus, 'info', '保存しています…');
  withTimeout(fb.updateEvent(currentEventId, copyContent(currentEvent), currentOwnerUid), TIMEOUT_MS).then(function (result) {
    if (attempt !== updateAttempt) {
      return;
    }
    if (result.ok) {
      updateState = null;
      updateIssueButton();
      setStatus(confirmStatus, null);
      showDone();
      return;
    }
    if (result.timeout) {
      updateState = 'UNKNOWN';
      updateIssueButton();
      setStatus(confirmStatus, 'info', messageFor('timeout'), [CHECK_ACTION]);
      return;
    }
    logError('updateEvent', result.error);
    updateState = null;
    updateIssueButton();
    var kind = result.error && result.error.kind;
    if (kind === 'not-signed-in') {
      showLogin();
      return;
    }
    var known = ['network', 'permission', 'owner-mismatch', 'resource-exhausted'].indexOf(kind) !== -1 ? kind : 'other';
    setStatus(confirmStatus, 'error', messageFor(known));
  });
}

/** 編集のタイムアウト後：サーバーの内容と比べ、同じなら完了、違えば同じ内容の更新を送り直す。 */
function checkUpdate() {
  var attempt = ++updateAttempt;
  updateState = 'CHECKING';
  updateIssueButton();
  setStatus(confirmStatus, 'info', '状態を確認しています…');
  withTimeout(fb.loadEvent(currentEventId), TIMEOUT_MS).then(function (result) {
    if (attempt !== updateAttempt) {
      return;
    }
    updateState = 'UNKNOWN';
    updateIssueButton();
    if (result.timeout) {
      setStatus(confirmStatus, 'info', messageFor('timeout'), [CHECK_ACTION]);
      return;
    }
    if (!result.ok) {
      logError('loadEvent', result.error);
      var kind = result.error && result.error.kind === 'network' ? 'network' : 'other';
      setStatus(confirmStatus, 'error', messageFor(kind), [CHECK_ACTION]);
      return;
    }
    var r = result.value;
    if (r.exists && r.data.ownerUid === currentOwnerUid && sameContent(r.data, currentEvent)) {
      updateState = null;
      updateIssueButton();
      setStatus(confirmStatus, null);
      showDone();
      return;
    }
    if (!r.exists || r.data.ownerUid !== currentOwnerUid) {
      setStatus(confirmStatus, 'error', messageFor('other'));
      updateState = null;
      updateIssueButton();
      return;
    }
    if (!currentUser) {
      showLogin();
      return;
    }
    updateState = null;
    sendUpdate();
  });
}

/** 「状態を確認する」 */
function onCheckStateClick() {
  if (isBusy()) {
    return;
  }
  withFirebase().then(function (ok) {
    if (!ok) {
      setStatus(confirmStatus, 'error', messageFor('unavailable'), [RELOAD_ACTION], RELOAD_NOTE);
      return;
    }
    if (saveSession && saveSession.state === 'UNKNOWN') {
      checkState(saveSession);
    } else if (!saveSession && updateState === 'UNKNOWN') {
      checkUpdate();
    }
  });
}

/* ============================================================
 * 完了画面・共有URL
 * ============================================================ */

var shareInput = document.getElementById('share-url');
var copyButton = document.getElementById('btn-copy');
var shareButton = document.getElementById('btn-share');

function buildShareUrl(id) {
  return location.origin + location.pathname + '#event=' + id;
}

function showDone() {
  shareInput.value = buildShareUrl(currentEventId);
  shareButton.hidden = typeof navigator.share !== 'function';
  setStatus(doneStatus, null);
  renderEvent(currentEvent);
  renderAuthState();
  showScreen('screen-done');
}

copyButton.addEventListener('click', function () {
  var url = shareInput.value;
  var onFail = function () {
    setStatus(doneStatus, 'error', 'コピーできませんでした。URLを長押しして手動でコピーしてください。');
    shareInput.focus();
    shareInput.select();
  };
  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    onFail();
    return;
  }
  navigator.clipboard.writeText(url).then(function () {
    setStatus(doneStatus, 'info', 'URLをコピーしました。');
  }, onFail);
});

shareButton.addEventListener('click', function () {
  if (typeof navigator.share !== 'function') {
    return;
  }
  navigator.share({ title: currentEvent ? currentEvent.title : '強制さん', url: shareInput.value }).catch(function (err) {
    if (err && err.name === 'AbortError') {
      return; // 共有シートのキャンセルはエラー扱いにしない
    }
    setStatus(doneStatus, 'error', '共有メニューを開けませんでした。URLをコピーして共有してください。');
  });
});

/* ============================================================
 * 閲覧画面（共有URLからの読み込み）
 * ============================================================ */

var viewContent = document.getElementById('view-content');

function setViewMode(mode) {
  viewContent.hidden = mode !== 'content';
  if (mode !== 'content') {
    ownerCard.hidden = true;
  }
}

function showViewError(kind, actions, note) {
  viewHasError = true;
  setViewMode('error');
  setStatus(viewStatus, 'error', messageFor(kind), actions, note);
  if (isScreenVisible('screen-view')) {
    updateTitle(document.getElementById('screen-view'));
  }
}

/** 共有URLの hash を解析する。initial は起動時の1回目。 */
function handleHash(initial) {
  var hash = location.hash;
  if (hash.indexOf('#event=') !== 0) {
    return; // 起動時はトップのまま。hashchange 時は表示中の画面を変えない
  }
  clearSafetyAck();   // 共有URLでほかのイベントへ移ったら、安全確認の引き継ぎは使わない（改善01）
  var id = hash.slice('#event='.length);
  if (!EVENT_ID_PATTERN.test(id)) {
    // Firestore にアクセスせずにエラー（hash は残す）
    ++loadAttempt;
    viewEventId = null;
    showViewError('invalid-id');
    showScreen('screen-view');
    return;
  }
  if (!initial && isScreenVisible('screen-view') && id === viewEventId && !viewHasError && viewEventId === currentEventId) {
    return; // 表示中と同じイベント
  }
  showEventFromStore(id);
}

function showEventFromStore(id) {
  var attempt = ++loadAttempt;
  viewEventId = id;
  viewHasError = false;
  setViewMode('loading');
  setStatus(viewStatus, 'info', '読み込んでいます…');
  showScreen('screen-view');

  withFirebase().then(function (ok) {
    if (attempt !== loadAttempt) {
      return null;
    }
    if (!ok) {
      showViewError('unavailable', [RELOAD_ACTION], RELOAD_NOTE);
      return null;
    }
    return withTimeout(fb.loadEvent(id), TIMEOUT_MS).then(function (result) {
      if (attempt !== loadAttempt) {
        return;
      }
      var retry = [{ label: '再試行', onClick: function () { showEventFromStore(id); } }];
      if (result.timeout) {
        showViewError('network', retry);
        return;
      }
      if (!result.ok) {
        logError('loadEvent', result.error);
        showViewError(result.error && result.error.kind === 'network' ? 'network' : 'other', retry);
        return;
      }
      if (!result.value.exists) {
        showViewError('not-found');
        return;
      }
      var data = result.value.data;
      if (!validateStoredEvent(data)) {
        showViewError('invalid-data');
        return;
      }
      // 別のイベントを開いたので、作成途中の保存状態は破棄する（古い結果は sid の確認で無視される）
      saveSession = null;
      updateState = null;
      ++updateAttempt;
      editBaseEvent = null;
      currentEvent = copyContent(data);
      currentEventId = id;
      currentOwnerUid = data.ownerUid;
      renderEvent(currentEvent);
      setStatus(viewStatus, null);
      setViewMode('content');
      renderAuthState();
      updateIssueButton();
      resetResponseUi();
      loadResponseList(id);
      var view = document.getElementById('screen-view');
      updateTitle(view);
      var heading = view.querySelector('h1');
      if (heading) {
        heading.focus({ preventScroll: true });
      }
    });
  });
}

/* ============================================================
 * 出欠の回答・回答一覧（Phase 4-B）
 * ------------------------------------------------------------
 * 回答者の確認は、firebase-service.js の回答者用の匿名認証（イベント管理用の Google 認証とは別）で行う。
 * このファイルでは、回答者の UID（respondentUid）とログイン中の Google ユーザー（currentUser）を混同しない。
 *   - 編集権限の判定（ownerCard 等）は currentUser だけを使う
 *   - 「自分の回答」の判定は respondentUid だけを使う
 * ============================================================ */

var ANSWER_LABELS = { attending: '参加する', not_attending: '参加しない', undecided: '未定' };
var ANSWER_ORDER = ['attending', 'not_attending', 'undecided'];
var RESPONSE_NAME_MAX = 20;      // UTF-16 の単位数（Rules の size() と同じ数え方）
var RESPONSE_COMMENT_MAX = 100;

/**
 * 名前・コメントに含めてはいけない文字（Rules 候補の hasNoForbiddenChars と同じ範囲）：
 * Unicode の Cc（制御文字）・Cf（書式文字。Unicode 18.0.0）全体と、U+2028・U+2029。
 */
var FORBIDDEN_RANGES = [
  [0x0000, 0x001F], [0x007F, 0x009F], [0x00AD, 0x00AD], [0x0600, 0x0605], [0x061C, 0x061C],
  [0x06DD, 0x06DD], [0x070F, 0x070F], [0x0890, 0x0891], [0x08E2, 0x08E2], [0x180E, 0x180E],
  [0x200B, 0x200F], [0x202A, 0x202E], [0x2060, 0x2064], [0x2066, 0x206F], [0xFEFF, 0xFEFF],
  [0xFFF9, 0xFFFB], [0x110BD, 0x110BD], [0x110CD, 0x110CD], [0x13430, 0x1343F],
  [0x1BCA0, 0x1BCA3], [0x1D173, 0x1D17A], [0xE0001, 0xE0001], [0xE0020, 0xE007F],
  [0x2028, 0x2029]
];

function hasForbiddenChar(value) {
  for (var i = 0; i < value.length; i++) {
    var cp = value.codePointAt(i);
    if (cp > 0xFFFF) {
      i++;
    }
    for (var j = 0; j < FORBIDDEN_RANGES.length; j++) {
      if (cp >= FORBIDDEN_RANGES[j][0] && cp <= FORBIDDEN_RANGES[j][1]) {
        return true;
      }
    }
  }
  return false;
}

var responseForm = document.getElementById('response-form');
var responseNameInput = document.getElementById('r-name');
var responseCommentInput = document.getElementById('r-comment');
var responseAnswerRadios = Array.prototype.slice.call(responseForm.querySelectorAll('input[name="answer"]'));
var responseSaveButton = document.getElementById('btn-response-save');
var responseSaveLabel = document.getElementById('btn-response-save-label');
var responseStatus = document.getElementById('response-status');
var responseList = document.getElementById('response-list');
var responseSummary = document.getElementById('response-summary');
var responseListStatus = document.getElementById('response-list-status');

var respondentUid = null;      // 回答者用の匿名 UID（このブラウザで復元できた場合のみ）。Google の UID とは別
var responses = [];            // 表示中のイベントの回答一覧
var responsesEventId = null;   // responses を読み込んだイベントID
var responseFormTouched = false; // 回答フォームを利用者が編集したか（編集中は自分の回答で上書きしない）
var responseSaving = false;
var responseListAttempt = 0;

function readResponseForm() {
  var checked = responseAnswerRadios.filter(function (r) { return r.checked; })[0];
  return {
    name: responseNameInput.value.trim(),
    answer: checked ? checked.value : '',
    comment: responseCommentInput.value.trim()
  };
}

function validateResponse(values) {
  var errors = {};
  if (values.name === '') {
    errors.name = 'お名前を入力してください。';
  } else if (values.name.length > RESPONSE_NAME_MAX) {
    errors.name = 'お名前は' + RESPONSE_NAME_MAX + '文字以内で入力してください。';
  } else if (hasForbiddenChar(values.name)) {
    errors.name = 'お名前に使えない文字（改行・制御文字・書式文字など）が含まれています。';
  }
  if (ANSWER_ORDER.indexOf(values.answer) === -1) {
    errors.answer = '「参加する」「参加しない」「未定」のどれかを選んでください。';
  }
  if (values.comment.length > RESPONSE_COMMENT_MAX) {
    errors.comment = 'コメントは' + RESPONSE_COMMENT_MAX + '文字以内で入力してください。';
  } else if (hasForbiddenChar(values.comment)) {
    errors.comment = 'コメントに使えない文字（改行・制御文字・書式文字など）が含まれています。';
  }
  return errors;
}

function showResponseErrors(errors) {
  [['name', 'r-name-error', responseNameInput], ['answer', 'r-answer-error', null], ['comment', 'r-comment-error', responseCommentInput]].forEach(function (item) {
    var el = document.getElementById(item[1]);
    var message = errors[item[0]] || '';
    el.textContent = message;
    el.hidden = !message;
    if (item[2]) {
      if (message) {
        item[2].setAttribute('aria-invalid', 'true');
      } else {
        item[2].removeAttribute('aria-invalid');
      }
    }
  });
}

function findMyResponse() {
  if (!respondentUid) {
    return null;
  }
  return responses.filter(function (r) { return r.uid === respondentUid; })[0] || null;
}

/** 自分の回答があれば、フォームに入れる（利用者が編集中のときは上書きしない）。 */
function fillMyResponse() {
  var mine = findMyResponse();
  // 改善13 最終追加：ボタンの中に回答期限の表示（.btn-sub）があるので、文字だけを書き換える
  responseSaveLabel.textContent = mine ? '回答を変更する（任意）' : '回答する（任意）';
  if (!mine || responseFormTouched) {
    return;
  }
  responseNameInput.value = mine.name;
  responseCommentInput.value = mine.comment;
  responseAnswerRadios.forEach(function (r) {
    r.checked = r.value === mine.answer;
  });
}

function renderResponses() {
  while (responseList.firstChild) {
    responseList.removeChild(responseList.firstChild);
  }
  var sorted = responses.slice().sort(function (a, b) { return a.createdAt - b.createdAt; });
  var counts = { attending: 0, not_attending: 0, undecided: 0 };
  sorted.forEach(function (r) {
    counts[r.answer]++;
    var li = document.createElement('li');
    li.className = 'response-item';
    var head = document.createElement('p');
    head.className = 'response-head';
    var name = document.createElement('span');
    name.className = 'response-name';
    name.textContent = r.name;
    head.appendChild(name);
    if (respondentUid && r.uid === respondentUid) {
      var me = document.createElement('span');
      me.className = 'response-me';
      me.textContent = '（あなた）';
      head.appendChild(me);
    }
    var answer = document.createElement('span');
    answer.className = 'response-answer response-answer-' + r.answer;
    answer.textContent = ANSWER_LABELS[r.answer];
    head.appendChild(answer);
    li.appendChild(head);
    if (r.comment) {
      var comment = document.createElement('p');
      comment.className = 'response-comment';
      comment.textContent = r.comment;
      li.appendChild(comment);
    }
    responseList.appendChild(li);
  });
  // 件数の行：「参加する 1人」などの項目ごとに改行しない span にする（320px で項目名の途中で折り返さないため）。
  // 表示される文字列は従来どおり「参加する 1人・参加しない 1人・未定 2人」。
  responseSummary.textContent = '';
  if (sorted.length) {
    ANSWER_ORDER.forEach(function (key, i) {
      if (i > 0) responseSummary.appendChild(document.createTextNode('・'));
      var part = document.createElement('span');
      part.className = 'response-summary-item';
      part.textContent = ANSWER_LABELS[key] + ' ' + counts[key] + '人';
      responseSummary.appendChild(part);
    });
  } else {
    responseSummary.textContent = 'まだ回答はありません。';
  }
  fillMyResponse();
}

/** 別のイベントを表示するときに、回答欄と一覧を空にする。 */
function resetResponseUi() {
  ++responseListAttempt;
  responses = [];
  responsesEventId = null;
  responseFormTouched = false;
  responseForm.reset();
  showResponseErrors({});
  setStatus(responseStatus, null);
  setStatus(responseListStatus, null);
  responseSaveButton.disabled = responseSaving;
  renderResponses();
  responseSummary.textContent = '';
}

function loadResponseList(eventId) {
  if (!fb || !eventId) {
    return;
  }
  var attempt = ++responseListAttempt;
  setStatus(responseListStatus, 'info', '回答一覧を読み込んでいます…');
  withTimeout(fb.loadResponses(eventId), TIMEOUT_MS).then(function (result) {
    if (attempt !== responseListAttempt || eventId !== viewEventId) {
      return;
    }
    if (result.timeout || !result.ok) {
      if (!result.timeout) {
        logError('loadResponses', result.error);
      }
      var kind = result.timeout || (result.error && result.error.kind === 'network') ? 'network' : 'other';
      setStatus(responseListStatus, 'error', '回答一覧を読み込めませんでした。' + messageFor(kind),
        [{ label: '再試行', onClick: function () { loadResponseList(eventId); } }]);
      // 2026-12-30 簡素化修正：回答一覧は折りたたみ（初期状態は閉じる）なので、エラーと「再試行」が隠れないよう開く
      var responseListBox = document.getElementById('view-response-list');
      if (responseListBox) {
        responseListBox.open = true;
      }
      return;
    }
    responses = result.value;
    responsesEventId = eventId;
    setStatus(responseListStatus, null);
    renderResponses();
  });
}

var RESPONSE_ERROR_TEXT = {
  'respondent-unsupported': 'このブラウザでは回答を保存できません（必要な機能が使えません）。最新版のブラウザでお試しください。',
  'respondent-storage': 'このブラウザに回答者の情報を保存できないため、回答を保存しませんでした。プライベートブラウズを解除するか、サイトのデータの保存を許可してから、ページを再読み込みしてください。',
  'respondent-lost': 'このブラウザで以前に回答したときの情報を確認できなかったため、回答を保存しませんでした。ほかのタブで強制さんを開いている場合は、少し待ってからもう一度お試しください。',
  'respondent-mismatch': '回答者の確認ができなかったため、回答を保存しませんでした。ページを再読み込みしてから、もう一度お試しください。',
  'permission': '回答を保存できませんでした。イベントが存在しないか、入力内容が正しくありません。'
};

function saveMyResponse() {
  if (responseSaving || !viewEventId || viewHasError) {
    return;
  }
  var values = readResponseForm();
  var errors = validateResponse(values);
  showResponseErrors(errors);
  if (errors.name || errors.answer || errors.comment) {
    if (errors.name) {
      responseNameInput.focus();
    } else if (errors.answer) {
      responseAnswerRadios[0].focus();
    } else {
      responseCommentInput.focus();
    }
    return;
  }
  if (!fb) {
    setStatus(responseStatus, 'error', messageFor('unavailable'), [RELOAD_ACTION], RELOAD_NOTE);
    return;
  }
  var eventId = viewEventId;
  responseSaving = true;
  responseSaveButton.disabled = true;
  setStatus(responseStatus, 'info', '保存しています…');
  withTimeout(fb.saveResponse(eventId, values), TIMEOUT_MS).then(function (result) {
    responseSaving = false;
    responseSaveButton.disabled = false;
    if (eventId !== viewEventId) {
      return;
    }
    if (result.timeout) {
      setStatus(responseStatus, 'error', '通信に時間がかかっています。しばらくしてから「一覧を更新」を押して、回答が保存されたか確認してください。');
      return;
    }
    if (!result.ok) {
      logError('saveResponse', result.error);
      var kind = result.error && result.error.kind;
      setStatus(responseStatus, 'error', RESPONSE_ERROR_TEXT[kind] || messageFor(kind));
      return;
    }
    respondentUid = result.value.uid;
    responseFormTouched = false;
    setStatus(responseStatus, 'info', result.value.created
      ? '回答しました。この端末・このブラウザからなら、あとで変更できます。'
      : '回答を変更しました。');
    loadResponseList(eventId);
  });
}

/** 回答者用の匿名 UID が変わった（復元・ほかのタブでの回答など）ときに、一覧の「（あなた）」とフォームを合わせる。 */
function onRespondentChanged(uid) {
  respondentUid = uid;
  renderResponses();
  if (!responses.length && responsesEventId === null) {
    responseSummary.textContent = '';
  }
}

responseSaveButton.addEventListener('click', saveMyResponse);
responseForm.addEventListener('submit', function (event) {
  event.preventDefault();
});
responseForm.addEventListener('input', function () {
  responseFormTouched = true;
});
responseForm.addEventListener('change', function () {
  responseFormTouched = true;
});
document.getElementById('btn-response-reload').addEventListener('click', function () {
  loadResponseList(viewEventId);
});

/* ============================================================
 * ログイン画面
 * ============================================================ */

var loginButton = document.getElementById('btn-google-login');

function showLogin() {
  setStatus(loginStatus, null);
  loginButton.disabled = false;
  showScreen('screen-login');
}

/** 確認画面へ戻る（ログイン後・ログインせずに戻る場合とも、安全確認3項目をリセット。Q2・G2）。
 *  ただし、未ログインで3項目を確認済みのままログインに成功した場合は、loginButton の処理で引き継ぐ（改善01）。 */
function backToConfirm(message) {
  clearSafetyAck();
  resetSafetyChecks();
  showScreen('screen-confirm');
  renderConfirmStatusOnEnter();
  if (message) {
    setStatus(confirmStatus, 'info', message);
  }
}

loginButton.addEventListener('click', function () {
  if (!fb) {
    setStatus(loginStatus, 'error', messageFor('unavailable'), [RELOAD_ACTION], RELOAD_NOTE);
    return;
  }
  loginButton.disabled = true;
  setStatus(loginStatus, 'info', 'ログインしています…');
  // ポップアップがブロックされないよう、クリック処理の中で同期的に呼ぶ（前に await を置かない）
  fb.signInWithGoogle().then(function (user) {
    loginButton.disabled = false;
    onAuthChanged(user);
    var fixedOwner = saveSession ? saveSession.ownerUid : (currentEventId !== null ? currentOwnerUid : null);
    if (fixedOwner && user && user.uid !== fixedOwner) {
      backToConfirm(null);   // 引き継ぎの記録も消す
      setStatus(confirmStatus, 'error', messageFor('owner-mismatch'));
      return;
    }
    // 改善01：ログイン前に3項目すべて確認済みなら、確認をやり直させずに、そのまま発令へ進む。
    // チェック欄は確認済みのまま表示し、発令は通常どおり issueEvent()（ログイン状態・所有者・権限の確認）を通す。
    // 失敗した場合は確認画面にエラーが表示され、チェック済みのまま「発令する」で再試行できる。
    if (user && takeSafetyAck()) {
      checks.forEach(function (c) {
        c.checked = true;
      });
      updateIssueButton();
      showScreen('screen-confirm');
      renderConfirmStatusOnEnter();
      setStatus(confirmStatus, 'info', 'ログインしました。布告しています…');
      issueEvent();
      return;
    }
    backToConfirm('ログインしました。内容を確認して、もう一度『布告する』を押してください。');
  }, function (error) {
    loginButton.disabled = false;
    logError('signInWithGoogle', error);
    var kind = error && error.kind;
    var known = ['popup-blocked', 'cancelled', 'unauthorized-domain', 'network'].indexOf(kind) !== -1 ? kind : 'other';
    setStatus(loginStatus, 'error', messageFor(known));
  });
});

document.getElementById('btn-login-back').addEventListener('click', function () {
  backToConfirm(null);
});

document.getElementById('btn-logout').addEventListener('click', function () {
  if (!fb) {
    return;
  }
  fb.signOutUser().catch(function (error) {
    logError('signOutUser', error);
  });
});

/* ============================================================
 * 画面遷移の操作
 * ============================================================ */

/** トップ「イベントを作成する」：新規作成としてフォームを初期化する。 */
function startNewEvent() {
  currentEvent = null;
  currentEventId = null;
  currentOwnerUid = null;
  saveSession = null;   // 作成途中の保存状態は破棄（遅れて届いた古い結果は sid の確認で無視される）
  clearSafetyAck();
  updateState = null;
  ++updateAttempt;
  updateIssueButton();
  setStatus(confirmStatus, null);
  editBaseEvent = null;
  form.reset(); // HTMLの初期値（お言葉の掲載・お言葉はどちらも未選択、回答期限は「期限なし」、自由コメントは空）に戻る
  formTarget = ''; // 改善13 追加：新規作成の対象者は常に ""
  updateConditionalFields();
  hasTriedSubmit = false;
  clearErrors();
  showScreen('screen-create');
}

/** 閲覧「このイベントを編集する」：本人のときだけ、保持中のイベントデータをフォームに復元する。 */
function startEdit() {
  if (!currentEvent || !currentUser || currentUser.uid !== currentOwnerUid) {
    return;
  }
  clearSafetyAck();
  // 2026-12-27（Q1-2=1-2-A）：編集を始めた時点の内容（保存済みの内容）を覚えておき、布告のときに比べる
  editBaseEvent = currentEvent;
  fillForm(currentEvent);
  showScreen('screen-create');
}

/** 作成「次へ（内容を確認）」：検証 → 保持 → 反映 → 安全確認リセット → 確認画面。 */
function goToConfirm() {
  var values = readForm();
  var errors = validate(values);
  hasTriedSubmit = true;

  if (errors.length) {
    showErrors(errors);
    focusFirstError(errors);
    return;
  }

  clearErrors();
  clearSafetyAck();
  currentEvent = buildEventFromForm(values);
  renderEvent(currentEvent);
  resetSafetyChecks();
  showScreen('screen-confirm');
  renderConfirmStatusOnEnter();
}

/** 完了「イベントを表示する」：保持中のイベントを閲覧画面に表示する（再読み込みはしない）。 */
function showSavedEvent() {
  if (!currentEvent || !currentEventId) {
    return;
  }
  ++loadAttempt;
  viewEventId = currentEventId;
  viewHasError = false;
  renderEvent(currentEvent);
  setStatus(viewStatus, null);
  setViewMode('content');
  renderAuthState();
  showScreen('screen-view');
  resetResponseUi();
  loadResponseList(currentEventId);
}

document.getElementById('btn-to-confirm').addEventListener('click', goToConfirm);
document.getElementById('btn-edit').addEventListener('click', startEdit);
document.getElementById('btn-show-event').addEventListener('click', showSavedEvent);
issueButton.addEventListener('click', issueEvent);

document.addEventListener('click', function (event) {
  var actionEl = event.target.closest('[data-action]');
  if (actionEl && actionEl.getAttribute('data-action') === 'new-event') {
    event.preventDefault();
    startNewEvent();
    return;
  }

  // data-goto 属性を持つボタンで画面遷移
  var trigger = event.target.closest('[data-goto]');
  if (!trigger || trigger.disabled) {
    return;
  }
  event.preventDefault();
  var targetId = trigger.getAttribute('data-goto');
  clearSafetyAck();   // ログイン画面から離れたら、安全確認の引き継ぎは使わない（改善01）
  showScreen(targetId);
  if (targetId === 'screen-confirm') {
    renderConfirmStatusOnEnter();
  }
});

/* ============================================================
 * 起動
 * ============================================================ */

/* 2026-12-13 改善07：閲覧画面のアプリ説明。
 * トップの「どんなアプリ？」「たとえば、こんな使い方」（data-explain つきの details）を複製して、閲覧画面の #view-explain に入れる。
 * 文面を二重に書かないことで、トップと閲覧画面の説明が食い違わないようにする。
 * 複製は閉じた状態から始め、id は重複しないよう外す。トップとは別の要素なので、開閉は互いに影響しない。 */
function reuseExplainSections() {
  var slot = document.getElementById('view-explain');
  if (!slot || slot.childElementCount > 0) {
    return;
  }
  var sources = document.querySelectorAll('#screen-top details[data-explain]');
  for (var i = 0; i < sources.length; i++) {
    var copy = sources[i].cloneNode(true);
    copy.open = false;
    copy.removeAttribute('data-explain');
    copy.setAttribute('data-explain-copy', sources[i].getAttribute('data-explain'));
    var withId = copy.querySelectorAll('[id]');
    for (var j = 0; j < withId.length; j++) {
      withId[j].removeAttribute('id');
    }
    // 2026-12-13 改善09：画面上部の文字リンク（aria-controls）から指せるよう、複製した details 自体にだけ id を付ける
    copy.id = 'view-explain-' + sources[i].getAttribute('data-explain');
    slot.appendChild(copy);
  }
}

/* 2026-12-13 改善09：閲覧画面上部の文字リンク「どんなアプリ？」「たとえば、こんな使い方」。
 * 押すと、画面下の説明（reuseExplainSections の複製）を開き、見出しが見える位置へ移動して、見出し（summary）にフォーカスを移す。
 * すでに開いているときは閉じずに移動だけする。2つの説明は別々に開閉する（片方を開いても、もう片方は変えない）。
 * URL の hash（#event=…）は変えない。 */
function openExplainSection(key) {
  var section = document.getElementById('view-explain-' + key);
  if (!section) {
    return;
  }
  section.open = true;
  var summary = section.querySelector(':scope > summary');
  var target = summary || section;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  if (summary) {
    summary.focus({ preventScroll: true });
  }
}

document.addEventListener('click', function (event) {
  var link = event.target.closest('[data-open-explain]');
  if (!link) {
    return;
  }
  event.preventDefault();
  openExplainSection(link.getAttribute('data-open-explain'));
});

function init() {
  reuseExplainSections();

  window.addEventListener('hashchange', function () {
    handleHash(false);
  });

  firebaseReady = import('./firebase-service.js').then(function (module) {
    if (firebaseAvailable === false) {
      return false; // 30秒を超えて失敗扱いにした後に読み込めた場合も、再読み込みまでは使わない
    }
    fb = module;
    firebaseAvailable = true;
    module.watchAuthState(onAuthChanged);
    module.watchRespondent(onRespondentChanged);
    return true;
  }, function (error) {
    console.warn('[強制さん] firebase-service.js を読み込めませんでした:', error && error.message);
    fb = null;
    firebaseAvailable = false;
    return false;
  });

  handleHash(true);
}

init();
