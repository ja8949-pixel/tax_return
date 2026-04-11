/* ======================================
   연말정산 도우미 - 메인 로직 v2
   핵심: 최소 입력 → 최대 절세 안내
====================================== */

// ==================== 데이터 ====================

const STORE_KEY = 'dadTaxHelper_v3';  // 기존 설정(연봉·부양가족 등) 유지

function freshData() {
    return {
        settings: {
            name: '', annualSalary: 0, dependents: 1, year: 2026,
            fixedDeductions: {   // 매월 고정 공제 (설정에서 1회 입력)
                union:    0,     // 노조회비
                lunch:    0,     // 조식대
                social:   0,     // 사회공헌
                identity: 0,     // 신분보장기금
            }
        },
        monthlyRecords: {},   // 'YYYY-MM': { gross, overrides:{} }  ← 월급
        monthlyBulk:  {},     // 'YYYY-MM': { credit, debit, ... }   ← 당해연도 월별 지출
        annualBulk:   {},     // 'YYYY':    { credit, debit, ... }   ← 이전연도 연간 지출
    };
}

let D = (function load() {
    try {
        const raw = localStorage.getItem(STORE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            const fresh  = freshData();
            // 중첩 settings 병합 (새 필드 fixedDeductions 유지)
            if (parsed.settings) {
                parsed.settings = Object.assign(fresh.settings, parsed.settings);
                if (!parsed.settings.fixedDeductions)
                    parsed.settings.fixedDeductions = fresh.settings.fixedDeductions;
            }
            return Object.assign(fresh, parsed);
        }
    } catch (e) {}
    return freshData();
})();

function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(D)); } catch (e) {}
}

// ==================== 포맷 ====================

function won(n) {
    return Math.abs(Math.round(n)).toLocaleString('ko-KR') + '원';
}
function manwon(n) {
    const m = Math.round(n / 10000);
    return m.toLocaleString('ko-KR') + '만원';
}
function wonFmt(n, signed = false) {
    const str = Math.abs(Math.round(n)).toLocaleString('ko-KR') + '원';
    if (!signed) return str;
    return n >= 0 ? '+' + str : '-' + str;
}
function monthLabel(yyyyMM) {
    const [y, m] = yyyyMM.split('-');
    return `${y}년 ${parseInt(m)}월`;
}
function todayStr()     { return new Date().toISOString().slice(0, 10); }
function thisMonthStr() { return new Date().toISOString().slice(0, 7); }

// 만원 단위 입력 헬퍼
function getManWon(id) {
    return (parseFloat(document.getElementById(id).value) || 0) * 10000;
}
function setManWon(id, 원val) {
    const el = document.getElementById(id);
    if (el) el.value = 원val > 0 ? 원val / 10000 : '';
}
function updatePreview(id) {
    const val = parseFloat(document.getElementById(id)?.value) || 0;
    const el  = document.getElementById(id + 'Preview');
    if (!el) return;
    if (val <= 0) { el.textContent = ''; return; }
    const 원 = val * 10000;
    if (원 >= 100_000_000) {
        const 억 = Math.floor(원 / 100_000_000);
        const 만 = Math.floor((원 % 100_000_000) / 10_000);
        el.textContent = `= ${억}억${만 > 0 ? ` ${만.toLocaleString()}만` : ''}원`;
    } else {
        el.textContent = `= ${원.toLocaleString('ko-KR')}원`;
    }
}

// ==================== 세금 계산 ====================

function 근로소득공제(총급여) {
    if (총급여 <= 5_000_000)   return 총급여 * 0.70;
    if (총급여 <= 15_000_000)  return 3_500_000  + (총급여 - 5_000_000)  * 0.40;
    if (총급여 <= 45_000_000)  return 7_500_000  + (총급여 - 15_000_000) * 0.15;
    if (총급여 <= 100_000_000) return 12_000_000 + (총급여 - 45_000_000) * 0.05;
    return Math.min(20_000_000, 14_750_000 + (총급여 - 100_000_000) * 0.02);
}

function 소득세(과세표준) {
    if (과세표준 <= 0)             return 0;
    if (과세표준 <= 14_000_000)    return 과세표준 * 0.06;
    if (과세표준 <= 50_000_000)    return 과세표준 * 0.15 - 1_260_000;
    if (과세표준 <= 88_000_000)    return 과세표준 * 0.24 - 5_760_000;
    if (과세표준 <= 150_000_000)   return 과세표준 * 0.35 - 15_440_000;
    if (과세표준 <= 300_000_000)   return 과세표준 * 0.38 - 19_940_000;
    if (과세표준 <= 500_000_000)   return 과세표준 * 0.40 - 25_940_000;
    if (과세표준 <= 1_000_000_000) return 과세표준 * 0.42 - 35_940_000;
    return 과세표준 * 0.45 - 65_940_000;
}

function 근로소득세액공제(산출세액, 총급여) {
    let credit = 산출세액 <= 1_300_000
        ? 산출세액 * 0.55
        : 715_000 + (산출세액 - 1_300_000) * 0.30;
    let limit;
    if (총급여 <= 33_000_000)      limit = 740_000;
    else if (총급여 <= 70_000_000) limit = Math.max(660_000, 740_000 - (총급여 - 33_000_000) * 0.008);
    else                            limit = Math.max(500_000, 660_000 - (총급여 - 70_000_000) * 0.5);
    return Math.min(credit, limit);
}

/**
 * 월 실수령액 계산 (4대보험 + 소득세 + 회사 고정·변동 공제)
 * overrides: {
 *   pension, health, longterm, employ, incometax, localtax  ← 4대보험·세금 (없으면 자동계산)
 *   union, lunch, social, identity                          ← 고정 공제 (없으면 settings.fixedDeductions 사용)
 *   loan, loanInt, other, healthAdj                         ← 변동 공제 (없으면 0)
 * }  모두 원 단위
 */
function 실수령액계산(월급여, 부양가족수, overrides = {}) {
    const fixed = D.settings.fixedDeductions || {};
    const auto  = {};

    const pensionBase   = Math.min(월급여, 5_900_000);
    auto.pension    = Math.round(pensionBase * 0.045);
    auto.health     = Math.round(월급여 * 0.03545);
    auto.longterm   = Math.round(auto.health * 0.1295);
    auto.employ     = Math.round(월급여 * 0.009);

    const 사회보험 = (overrides.pension  ?? auto.pension)
                   + (overrides.health   ?? auto.health)
                   + (overrides.longterm ?? auto.longterm)
                   + (overrides.employ   ?? auto.employ);

    // 소득세 추정
    const 연봉 = 월급여 * 12;
    const 과세표준 = Math.max(0,
        연봉 - 근로소득공제(연봉)
            - 부양가족수 * 1_500_000
            - 사회보험 * 12
    );
    let 연간세액 = 소득세(과세표준);
    연간세액 = Math.max(0, 연간세액 - 근로소득세액공제(연간세액, 연봉));

    auto.incometax = Math.round(연간세액 / 12);
    auto.localtax  = Math.round(auto.incometax * 0.1);

    // 고정 공제 (설정 기본값, override로 이번달만 변경 가능)
    auto.union    = fixed.union    || 0;
    auto.lunch    = fixed.lunch    || 0;
    auto.social   = fixed.social   || 0;
    auto.identity = fixed.identity || 0;

    const 국민연금  = overrides.pension   ?? auto.pension;
    const 건강보험  = overrides.health    ?? auto.health;
    const 장기요양  = overrides.longterm  ?? auto.longterm;
    const 고용보험  = overrides.employ    ?? auto.employ;
    const 월소득세  = overrides.incometax ?? auto.incometax;
    const 월지방세  = overrides.localtax  ?? auto.localtax;
    const 노조회비  = overrides.union     ?? auto.union;
    const 조식대    = overrides.lunch     ?? auto.lunch;
    const 사회공헌  = overrides.social    ?? auto.social;
    const 신분보장  = overrides.identity  ?? auto.identity;
    const 대출원금  = overrides.loan      || 0;
    const 대출이자  = overrides.loanInt   || 0;
    const 기타공제  = overrides.other     || 0;
    const 건보정산  = overrides.healthAdj || 0;

    const 기타합계  = 노조회비 + 조식대 + 사회공헌 + 신분보장 + 대출원금 + 대출이자 + 기타공제 + 건보정산;
    const 총공제    = 국민연금 + 건강보험 + 장기요양 + 고용보험 + 월소득세 + 월지방세 + 기타합계;
    const 실수령액  = 월급여 - 총공제;

    return {
        월급여, 실수령액, 총공제,
        국민연금, 건강보험, 장기요양, 고용보험, 월소득세, 월지방세,
        노조회비, 조식대, 사회공헌, 신분보장, 대출원금, 대출이자, 기타공제, 건보정산, 기타합계,
        auto,
    };
}

/** 신용카드 소득공제 계산 */
function 신용카드공제(총급여, 신용, 체크, 시장, 교통, 문화) {
    const 기준 = 총급여 * 0.25;
    // 문화비는 총급여 7천만 이하만 공제
    const 문화적용 = 총급여 <= 70_000_000 ? (문화 || 0) : 0;
    const 합계 = 신용 + 체크 + 시장 + 교통 + 문화적용;
    if (합계 <= 기준) return { deduction: 0, 기준, 합계, 문화적용 };

    let 잔여기준 = 기준;
    let 공제액 = 0;
    const apply = (amt, rate) => {
        const over = Math.max(0, amt - 잔여기준);
        잔여기준 = Math.max(0, 잔여기준 - amt);
        공제액 += over * rate;
    };
    apply(신용,      0.15);
    apply(체크,      0.30);
    apply(시장,      0.40);
    apply(교통,      0.40);
    apply(문화적용,  0.30);

    // 기본 공제한도
    let 기본한도;
    if (총급여 <= 70_000_000)       기본한도 = 3_000_000;
    else if (총급여 <= 120_000_000) 기본한도 = 2_500_000;
    else                             기본한도 = 2_000_000;

    // 추가 한도 (전통시장+대중교통+문화비)
    const 추가한도 = 총급여 <= 70_000_000 ? 3_000_000 : 2_000_000;
    const 추가공제가능 = Math.round((시장 + 교통 + 문화적용) * 0.40);

    const finalDeduction = Math.min(공제액, 기본한도 + Math.min(추가공제가능, 추가한도));
    return { deduction: Math.round(finalDeduction), 기준, 합계, 기본한도, 추가한도, 문화적용 };
}

/** 연말정산 종합 계산 */
function 연말정산계산(추가공제) {
    const 연도 = String(D.settings.year || 2026);
    const 부양 = D.settings.dependents || 1;

    let 총급여 = 0, 기납부세액 = 0;
    for (const [월, rec] of Object.entries(D.monthlyRecords)) {
        if (!월.startsWith(연도)) continue;
        총급여 += rec.gross || 0;
        const ov = rec.overrides || {};
        const c = 실수령액계산(rec.gross, 부양, ov);
        기납부세액 += c.월소득세 + c.월지방세;
    }
    if (총급여 === 0 && D.settings.annualSalary > 0) {
        총급여 = D.settings.annualSalary;
        const c = 실수령액계산(총급여 / 12, 부양);
        기납부세액 = (c.월소득세 + c.월지방세) * 12;
    }

    const exp = getExpByType(연도);

    // 소득공제
    const 근로소득공제액  = 근로소득공제(총급여);
    const 근로소득금액    = 총급여 - 근로소득공제액;
    const 월급여 = 총급여 / 12;
    const 국민연금연간    = Math.round(Math.min(월급여, 5_900_000) * 0.045) * 12;
    const 건강보험연간    = Math.round(월급여 * 0.03545) * 12;
    const 장기요양연간    = Math.round(건강보험연간 * 0.1295);
    const 고용보험연간    = Math.round(월급여 * 0.009) * 12;
    const 인적공제        = 부양 * 1_500_000;
    const 특별소득공제    = 건강보험연간 + 장기요양연간 + 고용보험연간;
    const 연금보험료공제  = 국민연금연간;

    const 카드공제Result  = 신용카드공제(총급여, exp.credit, exp.debit, exp.market, exp.transit, exp.culture);
    const 카드소득공제    = 카드공제Result.deduction;

    const 총소득공제 = 인적공제 + 특별소득공제 + 연금보험료공제 + 카드소득공제;
    const 과세표준   = Math.max(0, 근로소득금액 - 총소득공제);

    // 세액 계산
    let 산출세액 = Math.max(0, 소득세(과세표준));
    const 근로세액공제    = 근로소득세액공제(산출세액, 총급여);

    const 연금합계 = (추가공제.pension || 0) + (추가공제.irp || 0);
    const 연금한도 = 추가공제.irp > 0 ? 7_000_000 : 4_000_000;
    const 연금세율 = 총급여 <= 55_000_000 ? 0.165 : 0.132;
    const 연금세액공제    = Math.round(Math.min(연금합계, 연금한도) * 연금세율);

    const 의료비기준      = 총급여 * 0.03;
    const 의료비공제가능  = Math.max(0, exp.medical - 의료비기준);
    const 의료비세액공제  = Math.round(의료비공제가능 * 0.15);
    const 교육비세액공제  = Math.round(exp.education * 0.15);
    const 보험료세액공제  = Math.round(Math.min(exp.insurance, 1_000_000) * 0.12);
    const 기부금세액공제  = Math.round(exp.donation * 0.15);

    const 총세액공제 = 근로세액공제 + 연금세액공제 + 의료비세액공제 + 교육비세액공제 + 보험료세액공제 + 기부금세액공제;
    const 결정세액   = Math.max(0, 산출세액 - 총세액공제);
    const 지방소득세  = Math.round(결정세액 * 0.1);
    const 최종세액   = 결정세액 + 지방소득세;
    const 환급납부   = 기납부세액 - 최종세액;

    return {
        총급여, 근로소득공제액, 근로소득금액,
        인적공제, 특별소득공제, 연금보험료공제, 카드소득공제, 총소득공제, 과세표준,
        산출세액, 근로세액공제, 연금세액공제, 의료비세액공제, 교육비세액공제, 보험료세액공제, 기부금세액공제,
        총세액공제, 결정세액, 지방소득세, 최종세액, 기납부세액, 환급납부,
        exp, 카드공제Result, 의료비기준, 의료비공제가능, 연도, 추가공제,
    };
}

// ==================== 카드 전략 어드바이저 ====================

function getAdvisorData() {
    const 연도  = String(D.settings.year || 2026);
    const 총급여 = getTotalGross(연도) || D.settings.annualSalary || 0;
    if (총급여 === 0) return null;

    const exp   = getExpByType(연도);
    const 문화적용 = 총급여 <= 70_000_000 ? (exp.culture || 0) : 0;
    const 카드합계 = exp.credit + exp.debit + exp.market + exp.transit + 문화적용;
    const 기준   = 총급여 * 0.25;
    const 달성   = 카드합계 >= 기준;

    // 입력된 월 수 기반 남은 개월
    const enteredMonths = Object.keys(D.monthlyRecords).filter(k => k.startsWith(연도)).length;
    const 남은개월 = Math.max(0, 12 - enteredMonths);

    const 부족액  = Math.max(0, 기준 - 카드합계);
    const 월목표  = 남은개월 > 0 ? Math.ceil(부족액 / 남은개월 / 10000) * 10000 : 0;

    const 카드공제Result = 신용카드공제(총급여, exp.credit, exp.debit, exp.market, exp.transit, exp.culture);

    // 남은 기간 최대 추가 절세액 (모두 체크카드로 쓴다고 가정)
    const 잠재추가공제 = 달성 ? Math.min(부족액 * 0.30, 카드공제Result.기본한도 - 카드공제Result.deduction) : 0;

    // 전통시장/교통/문화 추가 공제 여지
    const 현재특별지출 = exp.market + exp.transit + 문화적용;
    const 특별한도  = 총급여 <= 70_000_000 ? 3_000_000 : 2_000_000;

    return {
        총급여, 기준, 카드합계, 달성, 부족액, 남은개월, 월목표,
        카드공제Result, 잠재추가공제, 현재특별지출, 특별한도, 문화가능: 총급여 <= 70_000_000,
        exp, 연도, enteredMonths,
    };
}

function renderAdvisor() {
    const a = getAdvisorData();
    const iconEl  = document.getElementById('advisorIcon');
    const titleEl = document.getElementById('advisorTitle');
    const bodyEl  = document.getElementById('advisorContent');

    if (!a) {
        iconEl.textContent  = '💳';
        titleEl.textContent = '카드 사용 전략';
        bodyEl.innerHTML    = '<p class="empty-state">설정에서 연봉을 입력하면 맞춤 전략을 알려드릴게요</p>';
        return;
    }

    const pct     = Math.min(100, a.카드합계 / a.기준 * 100).toFixed(1);
    const fillColor = a.달성 ? 'green' : 'blue';

    // 프로그레스 바
    const progressHTML = `
        <div class="adv-progress-label">
            <span>현재 ${manwon(a.카드합계)}</span>
            <span>기준 ${manwon(a.기준)} (25%)</span>
        </div>
        <div class="adv-progress-bar">
            <div class="adv-progress-fill ${fillColor}" style="width:${pct}%">
                ${pct >= 15 ? pct + '%' : ''}
            </div>
        </div>`;

    // 금액 요약 박스
    const amountBoxHTML = `
        <div class="adv-amount-row">
            <div class="adv-amount-box">
                <div class="lbl">카드 사용 합계</div>
                <div class="val">${manwon(a.카드합계)}</div>
            </div>
            <div class="adv-amount-box">
                <div class="lbl">공제 기준 (25%)</div>
                <div class="val">${manwon(a.기준)}</div>
            </div>
            <div class="adv-amount-box">
                <div class="lbl">현재 예상 공제액</div>
                <div class="val green">${manwon(a.카드공제Result.deduction)}</div>
            </div>
        </div>`;

    let statusHTML, guideHTML;

    if (!a.달성) {
        // === 기준 미달성 ===
        iconEl.textContent  = '🎯';
        titleEl.textContent = `카드 전략 — 기준까지 ${manwon(a.부족액)} 남았어요`;

        statusHTML = `
            <div class="adv-status not-reached">
                <div class="adv-status-title">⚠️ 아직 기준(25%) 미달성</div>
                ${progressHTML}
                ${amountBoxHTML}
                <div class="adv-tips">
                    <div class="adv-tip-item"><span class="ico">💳</span><span>지금은 <strong>신용카드로 혜택을 챙기면서</strong> 기준을 채워가세요. 어차피 기준 전 구간은 공제율이 같아요.</span></div>
                    <div class="adv-tip-item"><span class="ico">✅</span><span>기준(${manwon(a.기준)}) 달성 이후부터는 <strong>체크카드·현금</strong>으로 전환! 공제율이 2배(30%)가 돼요.</span></div>
                    <div class="adv-tip-item"><span class="ico">🏪</span><span>전통시장·대중교통은 공제율이 <strong>40%</strong>로 가장 높아요. 언제 쓰든 유리해요.</span></div>
                    ${a.문화가능 ? '<div class="adv-tip-item"><span class="ico">🎭</span><span>연봉 7천만원 이하이므로 도서·신문·공연·영화·수영장 이용료도 <strong>30% 공제</strong> 가능해요!</span></div>' : ''}
                </div>
            </div>`;

        if (a.남은개월 > 0 && a.월목표 > 0) {
            guideHTML = `
                <div class="adv-monthly-guide">
                    📅 남은 <strong>${a.남은개월}개월</strong> 기준 →
                    매달 <strong>${manwon(a.월목표)}</strong>씩 쓰면 기준 달성!<br>
                    <span style="opacity:0.85;font-size:0.88rem">기준 달성 후에는 무조건 체크카드·현금을 쓰세요 🔄</span>
                </div>`;
        } else {
            guideHTML = `<div class="adv-monthly-guide">기준액을 채우면 즉시 체크카드로 전환하세요!</div>`;
        }

    } else {
        // === 기준 달성 ===
        const 한도여유 = a.카드공제Result.기본한도 - a.카드공제Result.deduction;

        if (한도여유 > 50_000) {
            iconEl.textContent  = '✅';
            titleEl.textContent = `기준 달성! 지금부터 체크카드·현금 쓰세요`;

            statusHTML = `
                <div class="adv-status reached">
                    <div class="adv-status-title">✅ 기준(25%) 달성! 체크카드 모드로 전환</div>
                    ${progressHTML}
                    ${amountBoxHTML}
                    <div class="adv-tips">
                        <div class="adv-tip-item"><span class="ico">💳</span><span>이제부터는 <strong>체크카드·현금영수증</strong>을 쓰세요. 공제율 30%로 신용카드(15%)의 2배!</span></div>
                        <div class="adv-tip-item"><span class="ico">🏪</span><span>전통시장·대중교통(40%)을 활용하면 <strong>공제 한도 초과분도 추가 공제</strong> 받을 수 있어요.</span></div>
                        ${a.문화가능 ? '<div class="adv-tip-item"><span class="ico">🎭</span><span>도서·공연·영화·수영장도 <strong>30% 공제</strong>! 지출 탭에서 "문화/도서/공연"으로 기록하세요.</span></div>' : ''}
                        <div class="adv-tip-item"><span class="ico">📌</span><span>한도까지 <strong>${manwon(한도여유)}</strong> 여유 있어요. 체크카드로 채우면 최대 ${won(Math.round(한도여유 * 0.3))} 추가 절세 가능!</span></div>
                    </div>
                </div>`;
            guideHTML = `<div class="adv-monthly-guide">현재 예상 카드 소득공제: <strong>${manwon(a.카드공제Result.deduction)}</strong> → 절세 효과 약 <strong>${manwon(a.카드공제Result.deduction * 0.15)}</strong></div>`;

        } else {
            // 한도 거의 소진
            iconEl.textContent  = '🎉';
            titleEl.textContent = `카드 공제 한도 거의 달성!`;

            statusHTML = `
                <div class="adv-status near-limit">
                    <div class="adv-status-title">🎉 기본 한도(${manwon(a.카드공제Result.기본한도)}) 거의 달성!</div>
                    ${progressHTML}
                    ${amountBoxHTML}
                    <div class="adv-tips">
                        <div class="adv-tip-item"><span class="ico">🏪</span><span><strong>전통시장·대중교통</strong>은 기본 한도 초과 후에도 <strong>추가 한도(${manwon(a.특별한도)})</strong>로 별도 공제돼요!</span></div>
                        ${a.문화가능 ? '<div class="adv-tip-item"><span class="ico">🎭</span><span>문화·공연·영화비도 추가 한도에 포함! 적극 활용하세요.</span></div>' : ''}
                        <div class="adv-tip-item"><span class="ico">✨</span><span>일반 소비보다 <strong>전통시장·대중교통에 집중</strong>하면 추가 절세가 가능해요.</span></div>
                    </div>
                </div>`;
            guideHTML = `<div class="adv-monthly-guide">현재 예상 공제: <strong>${manwon(a.카드공제Result.deduction)}</strong> (추가 전통시장·교통·문화비 입력 시 더 늘어나요)</div>`;
        }
    }

    bodyEl.innerHTML = statusHTML + guideHTML;
}

// ==================== 탭 전환 ====================

function showTab(name) {
    document.querySelectorAll('.tab').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.getElementById(`tab-${name}`).classList.add('active');
    document.querySelector(`.nav-item[data-tab="${name}"]`).classList.add('active');
    if (name === 'dashboard') renderDashboard();
    if (name === 'expenses')  renderExpenses();
    if (name === 'salary')    renderSalaryHistory();
}

// ==================== 대시보드 ====================

function renderDashboard() {
    const s = D.settings;
    const 연도 = String(s.year || 2026);

    document.getElementById('welcomeMsg').textContent =
        s.name ? `${s.name} 님, 안녕하세요! 👋` : '설정에서 이름을 입력하세요';
    document.getElementById('heroYear').textContent = `${연도}년 예상 환급/납부액`;

    // 이번달 실수령
    let 실수령 = null;
    const 이번달 = thisMonthStr();
    if (D.monthlyRecords[이번달]) {
        const ov = D.monthlyRecords[이번달].overrides || {};
        실수령 = 실수령액계산(D.monthlyRecords[이번달].gross, s.dependents || 1, ov).실수령액;
    } else if (s.annualSalary > 0) {
        실수령 = 실수령액계산(s.annualSalary / 12, s.dependents || 1).실수령액;
    }
    document.getElementById('statNet').textContent = 실수령 ? won(실수령) : '-';

    // 올해 총 지출
    const exp지출 = getExpByType(연도);
    const 올해지출 = Object.values(exp지출).reduce((s, v) => s + v, 0);
    document.getElementById('statExpense').textContent = 올해지출 > 0 ? won(올해지출) : '-';

    // 카드 달성률
    const 총급여 = getTotalGross(연도) || s.annualSalary || 0;
    if (총급여 > 0) {
        const exp = getExpByType(연도);
        const 카드합계 = exp.credit + exp.debit + exp.market + exp.transit + (exp.culture || 0);
        const 달성률 = Math.min(100, Math.round(카드합계 / (총급여 * 0.25) * 100));
        document.getElementById('statCard').textContent = `${달성률}%`;
    } else {
        document.getElementById('statCard').textContent = '-';
    }

    // 환급/납부 예상
    if (총급여 > 0) {
        const r = 연말정산계산({ pension: 0, irp: 0 });
        const refund = r.환급납부;
        document.getElementById('heroRefund').textContent =
            refund >= 0
                ? `+ ${Math.round(refund).toLocaleString('ko-KR')}원 환급 예상 💙`
                : `- ${Math.abs(Math.round(refund)).toLocaleString('ko-KR')}원 납부 예상 🔴`;
        document.getElementById('heroRefund').style.color = refund >= 0 ? '#6ee7b7' : '#fca5a5';

        const bar = document.getElementById('refundBar');
        if (refund >= 0) {
            bar.className = 'refund-bar-fill is-refund';
            bar.style.width = Math.min(45, refund / 500_000 * 45) + '%';
        } else {
            bar.className = 'refund-bar-fill is-payment';
            bar.style.width = Math.min(45, Math.abs(refund) / 500_000 * 45) + '%';
        }
        document.getElementById('refundHint').textContent =
            refund >= 0
                ? '연금저축·IRP 등 추가 공제로 환급을 더 늘릴 수 있어요!'
                : '연금저축·IRP·의료비 공제를 꼭 확인해보세요.';
    } else {
        document.getElementById('heroRefund').textContent = '연봉을 입력하면 계산됩니다';
        document.getElementById('refundHint').textContent = '⚙️ 설정 버튼에서 연봉을 입력해주세요';
    }

    // 어드바이저
    renderAdvisor();

    // 절세 팁
    renderDailyTip(연도, 총급여);
}

function renderDailyTip(연도, 총급여) {
    const el = document.getElementById('dailyTip');
    if (총급여 === 0) { el.textContent = '설정에서 연봉을 입력하면 맞춤 팁을 드릴게요!'; return; }
    const exp  = getExpByType(연도);
    const tips = [];
    const 기준 = 총급여 * 0.25;
    const 카드합계 = exp.credit + exp.debit + exp.market + exp.transit + (exp.culture || 0);
    if (카드합계 < 기준) {
        tips.push(`연봉 ${manwon(총급여)} 기준, 카드 공제는 ${manwon(기준)} 넘어야 시작돼요. 지금은 신용카드 혜택을 챙기면서 기준을 채워가세요.`);
    }
    if (exp.market < 500_000) tips.push(`전통시장 공제율은 40%로 제일 높아요! 이번 주 장보기를 재래시장에서 해보시면 어떨까요?`);
    if (총급여 <= 70_000_000) tips.push(`연봉 7천만원 이하이므로 도서·신문·공연·영화·수영장도 30% 공제! 지출 탭에서 "문화/도서/공연"으로 기록하세요.`);
    tips.push(`연금저축 400만원 + IRP 300만원 납입 시 최대 ${총급여 <= 55_000_000 ? '115만 5천원' : '92만 4천원'} 세액공제! 연말정산 탭에서 확인해보세요.`);
    tips.push(`보험료(실손·생명 등)는 연 100만원 한도 내 12% 세액공제를 받을 수 있어요. 지출 탭에 기록했는지 확인해보세요.`);
    el.textContent = tips[Math.floor(Date.now() / 86_400_000) % tips.length];
}

// ==================== 월급 탭 ====================

// 현재 편집 중인 월 (직접수정용)
let currentEditMonth = null;

function addSalaryRecord() {
    const month = document.getElementById('salaryMonth').value;
    const gross = getManWon('salaryGross');
    if (!month || gross <= 0) { alert('연/월과 세전 월급을 입력해주세요.'); return; }

    D.monthlyRecords[month] = { gross, overrides: {} };
    save();
    currentEditMonth = month;
    const result = 실수령액계산(gross, D.settings.dependents || 1);
    renderSalaryBreakdown(result, {});
    renderSalaryHistory();
    renderDashboard();
    document.getElementById('salaryBreakdownCard').scrollIntoView({ behavior: 'smooth' });
}

function renderSalaryBreakdown(result, overrides) {
    const card = document.getElementById('salaryBreakdownCard');
    card.style.display = 'block';

    const ovMark = (key) => overrides[key] != null
        ? `<span class="bk-override-badge">수정됨</span>` : '';
    const deductRow = (label, val, key) => val > 0 || overrides[key] != null
        ? `<div class="bk-row bk-deduct"><span class="bk-label">${label} ${ovMark(key)}</span><span class="bk-val${overrides[key] != null ? ' overridden' : ''}">-${won(val)}</span></div>`
        : '';

    document.getElementById('salaryBreakdown').innerHTML = `
        <div class="bk-row"><span class="bk-label">세전 지급총액</span><span class="bk-val">${won(result.월급여)}</span></div>
        <div class="bk-section-label">─ 4대보험</div>
        ${deductRow('건강보험 (3.545%)',   result.건강보험, 'health')}
        ${deductRow('장기요양보험',         result.장기요양, 'longterm')}
        ${deductRow('국민연금 (4.5%)',      result.국민연금, 'pension')}
        ${deductRow('고용보험 (0.9%)',      result.고용보험, 'employ')}
        <div class="bk-section-label">─ 기타 공제</div>
        ${deductRow('노조회비',    result.노조회비, 'union')}
        ${deductRow('대출원금',    result.대출원금, 'loan')}
        ${deductRow('대출이자',    result.대출이자, 'loanInt')}
        ${deductRow('조식대',      result.조식대,   'lunch')}
        ${deductRow('사회공헌',    result.사회공헌,  'social')}
        ${deductRow('기타공제',    result.기타공제,  'other')}
        ${deductRow('신분보장기금', result.신분보장, 'identity')}
        ${deductRow('건강보험정산', result.건보정산, 'healthAdj')}
        <div class="bk-section-label">─ 세금</div>
        ${deductRow('소득세',      result.월소득세, 'incometax')}
        ${deductRow('주민세 (10%)', result.월지방세, 'localtax')}
        <div class="bk-row bk-total"><span>💰 실수령액</span><span>${won(result.실수령액)}</span></div>`;

    // 직접수정 필드 초기값 세팅
    const fd = D.settings.fixedDeductions || {};
    document.getElementById('ov_pension').value    = overrides.pension    ?? result.auto.pension;
    document.getElementById('ov_health').value     = overrides.health     ?? result.auto.health;
    document.getElementById('ov_longterm').value   = overrides.longterm   ?? result.auto.longterm;
    document.getElementById('ov_employ').value     = overrides.employ     ?? result.auto.employ;
    document.getElementById('ov_incometax').value  = overrides.incometax  ?? result.auto.incometax;
    document.getElementById('ov_localtax').value   = overrides.localtax   ?? result.auto.localtax;
    document.getElementById('ov_union').value      = overrides.union      ?? (fd.union    || 0);
    document.getElementById('ov_lunch').value      = overrides.lunch      ?? (fd.lunch    || 0);
    document.getElementById('ov_social').value     = overrides.social     ?? (fd.social   || 0);
    document.getElementById('ov_identity').value   = overrides.identity   ?? (fd.identity || 0);
    document.getElementById('ov_loan').value       = overrides.loan       ?? 0;
    document.getElementById('ov_loanInt').value    = overrides.loanInt    ?? 0;
    document.getElementById('ov_other').value      = overrides.other      ?? 0;
    document.getElementById('ov_healthAdj').value  = overrides.healthAdj  ?? 0;
}

function applyOverride() {
    if (!currentEditMonth || !D.monthlyRecords[currentEditMonth]) return;
    const ov = {
        pension:   parseInt(document.getElementById('ov_pension').value)   || undefined,
        health:    parseInt(document.getElementById('ov_health').value)    || undefined,
        longterm:  parseInt(document.getElementById('ov_longterm').value)  || undefined,
        employ:    parseInt(document.getElementById('ov_employ').value)    || undefined,
        incometax: parseInt(document.getElementById('ov_incometax').value) || undefined,
        localtax:  parseInt(document.getElementById('ov_localtax').value)  || undefined,
        union:     parseInt(document.getElementById('ov_union').value)     || undefined,
        lunch:     parseInt(document.getElementById('ov_lunch').value)     || undefined,
        social:    parseInt(document.getElementById('ov_social').value)    || undefined,
        identity:  parseInt(document.getElementById('ov_identity').value)  || undefined,
        loan:      parseInt(document.getElementById('ov_loan').value)      || undefined,
        loanInt:   parseInt(document.getElementById('ov_loanInt').value)   || undefined,
        other:     parseInt(document.getElementById('ov_other').value)     || undefined,
        healthAdj: parseInt(document.getElementById('ov_healthAdj').value) || undefined,
    };
    // undefined 제거
    Object.keys(ov).forEach(k => ov[k] === undefined && delete ov[k]);
    D.monthlyRecords[currentEditMonth].overrides = ov;
    save();
    const rec = D.monthlyRecords[currentEditMonth];
    const result = 실수령액계산(rec.gross, D.settings.dependents || 1, ov);
    renderSalaryBreakdown(result, ov);
    renderSalaryHistory();
    renderDashboard();
    // 직접수정 패널 닫기
    document.getElementById('overrideFields').style.display = 'none';
    document.getElementById('overrideToggleBtn').textContent = '📝 급여명세서와 금액이 다른 경우 직접 수정 ▼';
}

function resetOverride() {
    if (!currentEditMonth || !D.monthlyRecords[currentEditMonth]) return;
    D.monthlyRecords[currentEditMonth].overrides = {};
    save();
    const rec = D.monthlyRecords[currentEditMonth];
    const result = 실수령액계산(rec.gross, D.settings.dependents || 1);
    renderSalaryBreakdown(result, {});
    renderSalaryHistory();
    renderDashboard();
}

function renderSalaryHistory() {
    const el   = document.getElementById('salaryHistory');
    const keys = Object.keys(D.monthlyRecords).sort().reverse();
    if (keys.length === 0) { el.innerHTML = '<p class="empty-state">월급을 입력해주세요</p>'; return; }
    const 부양 = D.settings.dependents || 1;
    el.innerHTML = keys.map(k => {
        const rec  = D.monthlyRecords[k];
        const ov   = rec.overrides || {};
        const calc = 실수령액계산(rec.gross, 부양, ov);
        return `
        <div class="salary-row">
            <div>
                <div class="salary-month">${monthLabel(k)}</div>
                <div class="salary-gross">세전 ${won(rec.gross)} ${Object.keys(ov).length > 0 ? '<span class="bk-override-badge">수동입력</span>' : ''}</div>
            </div>
            <div class="salary-right">
                <div class="salary-net">${won(calc.실수령액)}</div>
                <div style="display:flex;gap:6px">
                    <button class="btn-del edit-btn" data-month="${k}">수정</button>
                    <button class="btn-del" data-month="${k}">삭제</button>
                </div>
            </div>
        </div>`;
    }).join('');

    el.querySelectorAll('.edit-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const k   = btn.dataset.month;
            const rec = D.monthlyRecords[k];
            currentEditMonth = k;
            const ov     = rec.overrides || {};
            const result = 실수령액계산(rec.gross, 부양, ov);
            document.getElementById('salaryMonth').value = k;
            setManWon('salaryGross', rec.gross);
            updatePreview('salaryGross');
            renderSalaryBreakdown(result, ov);
            document.getElementById('salaryBreakdownCard').scrollIntoView({ behavior: 'smooth' });
        });
    });
    el.querySelectorAll('.btn-del:not(.edit-btn)').forEach(btn => {
        btn.addEventListener('click', () => {
            delete D.monthlyRecords[btn.dataset.month];
            save();
            renderSalaryHistory();
            renderDashboard();
        });
    });
}

// ==================== 지출 탭 ====================

const TYPE_INFO = {
    credit:    { icon: '💳', name: '신용카드' },
    debit:     { icon: '💳', name: '체크카드/현금' },
    market:    { icon: '🏪', name: '전통시장' },
    transit:   { icon: '🚌', name: '대중교통' },
    culture:   { icon: '🎭', name: '문화/도서/공연' },
    medical:   { icon: '🏥', name: '의료비' },
    education: { icon: '📚', name: '교육비' },
    insurance: { icon: '🛡️', name: '보험료·기부금' },
    donation:  { icon: '❤️', name: '기부금' },
};

const BULK_FIELDS = ['credit', 'debit', 'market', 'transit', 'culture', 'medical', 'education', 'insurance'];

let selectedBulkMonth = null;  // 현재 선택된 월 (월별 모드)

// ── 메인 렌더 ──────────────────────────────────────────
function renderExpenses() {
    const year    = D.settings.year || 2026;
    const curYear = new Date().getFullYear();
    const isMonthly = year >= curYear;
    const 연도str = String(year);

    // 배너
    const banner = document.getElementById('yearModeBanner');
    banner.innerHTML = isMonthly
        ? `<div class="banner-monthly">📅 ${year}년 — <strong>월별 입력 모드</strong> (카드 명세서 기준 월별 입력)</div>`
        : `<div class="banner-annual">📊 ${year}년 — <strong>연간 합산 입력 모드</strong> (연간 이용내역서 기준 1회 입력)</div>`;

    // 섹션 전환
    document.getElementById('monthlyBulkSection').style.display = isMonthly ? 'block' : 'none';
    document.getElementById('annualBulkSection').style.display  = isMonthly ? 'none'  : 'block';

    if (isMonthly) {
        renderMonthGrid(year);
        renderMonthlyHistory(year);
    } else {
        document.getElementById('annualYearLabel').textContent = year + '년';
        fillAnnualFields(연도str);
    }

    renderCardUsage();
    renderExpenseSummary();
}

// ── 월 그리드 ──────────────────────────────────────────
function renderMonthGrid(year) {
    const el      = document.getElementById('monthGrid');
    const nowStr  = thisMonthStr();   // 'YYYY-MM'

    el.innerHTML = Array.from({ length: 12 }, (_, i) => {
        const m     = String(i + 1).padStart(2, '0');
        const key   = `${year}-${m}`;
        const data  = D.monthlyBulk[key];
        const hasData = data && BULK_FIELDS.some(f => (data[f] || 0) > 0);
        const isSel  = key === selectedBulkMonth;
        const isFut  = key > nowStr;
        return `<button class="month-tile${hasData ? ' has-data' : ''}${isSel ? ' selected' : ''}${isFut ? ' future' : ''}"
            data-month="${key}" ${isFut ? 'disabled' : ''}>${i + 1}월${hasData ? ' ✓' : ''}</button>`;
    }).join('');

    el.querySelectorAll('.month-tile:not([disabled])').forEach(btn => {
        btn.addEventListener('click', () => selectBulkMonth(btn.dataset.month));
    });
}

function selectBulkMonth(month) {
    selectedBulkMonth = month;
    const [y, m] = month.split('-');
    document.getElementById('selectedMonthTitle').textContent = `${y}년 ${parseInt(m)}월 지출 입력`;
    document.getElementById('monthlyFormCard').style.display = 'block';

    // 기존 데이터 채우기
    const data = D.monthlyBulk[month] || {};
    BULK_FIELDS.forEach(f => {
        const el = document.getElementById(`bi_${f}`);
        if (el) el.value = (data[f] || 0) > 0 ? data[f] / 10000 : '';
    });

    renderMonthGrid(parseInt(y));
    document.getElementById('monthlyFormCard').scrollIntoView({ behavior: 'smooth' });
}

function saveMonthlyBulk() {
    if (!selectedBulkMonth) return;
    const data = {};
    let hasAny = false;
    BULK_FIELDS.forEach(f => {
        const v = parseFloat(document.getElementById(`bi_${f}`)?.value) || 0;
        data[f] = Math.round(v * 10000);
        if (data[f] > 0) hasAny = true;
    });

    if (hasAny) {
        D.monthlyBulk[selectedBulkMonth] = data;
    } else {
        delete D.monthlyBulk[selectedBulkMonth];
    }
    save();
    renderExpenses();
    renderDashboard();

    const btn = document.getElementById('btnSaveMonthly');
    btn.textContent = '✅ 저장됐어요!';
    setTimeout(() => { btn.textContent = '💾 저장'; }, 1800);
}

// ── 월별 입력 현황 ──────────────────────────────────────
function renderMonthlyHistory(year) {
    const el = document.getElementById('monthlyHistory');
    const entries = Object.entries(D.monthlyBulk)
        .filter(([k]) => k.startsWith(String(year)))
        .sort(([a], [b]) => b.localeCompare(a));

    if (entries.length === 0) {
        el.innerHTML = '<p class="empty-state">아직 입력된 월이 없어요</p>';
        return;
    }

    el.innerHTML = entries.map(([month, data]) => {
        const cardTotal = (data.credit || 0) + (data.debit || 0) + (data.market || 0) + (data.transit || 0) + (data.culture || 0);
        const etcTotal  = (data.medical || 0) + (data.education || 0) + (data.insurance || 0);
        const [y, m]    = month.split('-');
        return `<div class="mh-row">
            <div>
                <div class="mh-month">${parseInt(m)}월</div>
                <div class="mh-detail">카드 ${manwon(cardTotal)}${etcTotal > 0 ? ` / 기타공제 ${manwon(etcTotal)}` : ''}</div>
            </div>
            <div class="mh-actions">
                <button class="btn-edit mh-edit" data-month="${month}">수정</button>
                <button class="btn-del"          data-month="${month}">삭제</button>
            </div>
        </div>`;
    }).join('');

    el.querySelectorAll('.mh-edit').forEach(btn =>
        btn.addEventListener('click', () => selectBulkMonth(btn.dataset.month))
    );
    el.querySelectorAll('.btn-del').forEach(btn => {
        btn.addEventListener('click', () => {
            delete D.monthlyBulk[btn.dataset.month];
            if (selectedBulkMonth === btn.dataset.month) {
                selectedBulkMonth = null;
                document.getElementById('monthlyFormCard').style.display = 'none';
            }
            save();
            renderExpenses();
            renderDashboard();
        });
    });
}

// ── 연간 합산 ──────────────────────────────────────────
function fillAnnualFields(연도str) {
    const data = (D.annualBulk || {})[연도str] || {};
    BULK_FIELDS.forEach(f => {
        const el = document.getElementById(`ai_${f}`);
        if (el) el.value = (data[f] || 0) > 0 ? data[f] / 10000 : '';
    });
}

function saveAnnualBulk() {
    const 연도str = String(D.settings.year);
    const data = {};
    let hasAny = false;
    BULK_FIELDS.forEach(f => {
        const v = parseFloat(document.getElementById(`ai_${f}`)?.value) || 0;
        data[f] = Math.round(v * 10000);
        if (data[f] > 0) hasAny = true;
    });

    if (!D.annualBulk) D.annualBulk = {};
    if (hasAny) {
        D.annualBulk[연도str] = data;
    } else {
        delete D.annualBulk[연도str];
    }
    save();
    renderExpenses();
    renderDashboard();

    const btn = document.getElementById('btnSaveAnnual');
    btn.textContent = '✅ 저장됐어요!';
    setTimeout(() => { btn.textContent = '저장'; }, 1800);
}

// ── 카드 공제 현황 (공통) ───────────────────────────────
function renderCardUsage() {
    const el     = document.getElementById('cardUsageContent');
    const 연도   = String(D.settings.year || 2026);
    const 총급여  = getTotalGross(연도) || D.settings.annualSalary || 0;
    const exp    = getExpByType(연도);
    if (총급여 === 0) { el.innerHTML = '<p class="empty-state">설정에서 연봉을 입력하면 분석해드릴게요</p>'; return; }

    const 기준    = 총급여 * 0.25;
    const 문화적용 = 총급여 <= 70_000_000 ? (exp.culture || 0) : 0;
    const 카드합계 = exp.credit + exp.debit + exp.market + exp.transit + 문화적용;
    const creditPct = Math.min(100, exp.credit / 기준 * 100);
    const debitPct  = Math.min(100 - creditPct, exp.debit / 기준 * 100);
    const marketPct = Math.min(100 - creditPct - debitPct, (exp.market + exp.transit + 문화적용) / 기준 * 100);
    const totalPct  = Math.min(100, 카드합계 / 기준 * 100);

    let msgClass, msgText;
    if (카드합계 < 기준) {
        msgClass = 'warn';
        msgText  = `⚠️ 기준까지 ${won(기준 - 카드합계)} 더 필요해요. 지금은 신용카드 혜택 챙기기 OK!`;
    } else if (exp.credit > exp.debit + exp.market + exp.transit) {
        msgClass = 'ok';
        msgText  = `✅ 기준 달성! 이제부터는 체크카드·현금영수증으로 전환하세요 (공제율 30%)`;
    } else {
        msgClass = 'great';
        msgText  = `🎉 기준 달성 + 체크카드 비중도 높아요! 전통시장·대중교통으로 추가 공제를 노려보세요.`;
    }

    el.innerHTML = `
        <p class="usage-desc">공제 기준: 총급여의 25% = ${won(기준)}</p>
        <div class="usage-lbl-row"><span>0</span><span>기준 ${won(기준)}</span></div>
        <div class="usage-track">
            <div class="usage-credit-fill"  style="width:${creditPct.toFixed(1)}%">${exp.credit > 0 ? '신용' : ''}</div>
            <div class="usage-debit-fill"   style="left:${creditPct.toFixed(1)}%;width:${debitPct.toFixed(1)}%">${exp.debit > 0 ? '체크' : ''}</div>
            <div class="usage-market-fill"  style="left:${(creditPct + debitPct).toFixed(1)}%;width:${marketPct.toFixed(1)}%"></div>
        </div>
        <div style="font-size:0.85rem;color:var(--muted);margin-bottom:6px">
            신용 ${won(exp.credit)} / 체크·현금 ${won(exp.debit)} / 시장·교통·문화 ${won(exp.market + exp.transit + 문화적용)} = <strong>${won(카드합계)}</strong> (${totalPct.toFixed(0)}%)
        </div>
        <div class="usage-msg ${msgClass}">${msgText}</div>`;
}

// ── 카테고리 요약 (공통) ────────────────────────────────
function renderExpenseSummary() {
    const el    = document.getElementById('expenseSummary');
    const 연도  = String(D.settings.year || 2026);
    const exp   = getExpByType(연도);
    const total = Object.values(exp).reduce((s, v) => s + v, 0);
    if (total === 0) { el.innerHTML = '<p class="empty-state">지출 내역이 없습니다</p>'; return; }
    const order = ['credit', 'debit', 'market', 'transit', 'culture', 'medical', 'education', 'insurance'];
    el.innerHTML = order.filter(k => exp[k] > 0).map(k => {
        const pct = (exp[k] / total * 100).toFixed(1);
        return `<div class="sum-item">
            <div class="sum-icon">${TYPE_INFO[k].icon}</div>
            <div class="sum-body">
                <div class="sum-name">${TYPE_INFO[k].name}</div>
                <div class="sum-bar-track"><div class="sum-bar-fill" style="width:${pct}%"></div></div>
            </div>
            <div class="sum-amount">${won(exp[k])}</div>
        </div>`;
    }).join('');
}

// ==================== 연말정산 탭 ====================

function runTaxCalc() {
    const pension = getManWon('taxPension');
    const irp     = getManWon('taxIRP');
    const r       = 연말정산계산({ pension, irp });
    document.getElementById('taxResultSection').style.display = 'block';
    renderTaxResult(r);
    renderTaxDeduction(r);
    renderTaxAdvice(r);
    document.getElementById('taxResultSection').scrollIntoView({ behavior: 'smooth' });
}

function renderTaxResult(r) {
    const isRef = r.환급납부 >= 0;
    document.getElementById('taxResultMain').innerHTML = `
        <div class="tax-big">
            <div class="tax-big-label">${isRef ? '🙌 환급 예상 (돌려받는 돈)' : '⚠️ 추가 납부 예상 (더 내야 할 돈)'}</div>
            <div class="tax-big-amount ${isRef ? 'refund' : 'payment'}">
                ${isRef ? '+ ' : '- '}${Math.abs(Math.round(r.환급납부)).toLocaleString('ko-KR')}원
            </div>
            <div class="tax-big-sub">이미 낸 세금 ${won(r.기납부세액)} − 최종 세액 ${won(r.최종세액)}</div>
        </div>`;
}

function renderTaxDeduction(r) {
    const el  = document.getElementById('taxDeductionDetail');
    const row = (lbl, val, cls = '') =>
        `<div class="td-row"><span class="td-label">${lbl}</span><span class="td-val ${cls}">${val}</span></div>`;
    const head = (t) => `<div class="td-row td-head"><span>${t}</span></div>`;
    const sub  = (lbl, val) =>
        `<div class="td-row td-subtotal"><span>${lbl}</span><span>${val}</span></div>`;
    el.innerHTML = [
        head('📌 소득 계산'),
        row('총 급여 (세전)', won(r.총급여)),
        row('근로소득공제', `-${won(r.근로소득공제액)}`, 'minus'),
        sub('근로소득금액', won(r.근로소득금액)),
        head('📌 소득공제'),
        row('인적공제 (부양가족)', `-${won(r.인적공제)}`, 'minus'),
        row('건강·고용보험료 공제', `-${won(r.특별소득공제)}`, 'minus'),
        row('국민연금 공제', `-${won(r.연금보험료공제)}`, 'minus'),
        row('신용카드 등 소득공제', `-${won(r.카드소득공제)}`, 'minus'),
        sub('과세표준', won(r.과세표준)),
        head('📌 세액 계산'),
        row('산출세액', won(r.산출세액)),
        row('근로소득세액공제', `-${won(r.근로세액공제)}`, 'minus'),
        r.연금세액공제  > 0 ? row('연금저축·IRP 세액공제', `-${won(r.연금세액공제)}`, 'minus') : '',
        r.의료비세액공제 > 0 ? row('의료비 세액공제', `-${won(r.의료비세액공제)}`, 'minus') : '',
        r.교육비세액공제 > 0 ? row('교육비 세액공제', `-${won(r.교육비세액공제)}`, 'minus') : '',
        r.보험료세액공제 > 0 ? row('보험료 세액공제', `-${won(r.보험료세액공제)}`, 'minus') : '',
        r.기부금세액공제 > 0 ? row('기부금 세액공제', `-${won(r.기부금세액공제)}`, 'minus') : '',
        sub('결정세액', won(r.결정세액)),
        row('지방소득세 (10%)', won(r.지방소득세)),
        sub('최종 납부 세액', won(r.최종세액)),
        head('📌 최종 정산'),
        row('이미 낸 세금', won(r.기납부세액), 'plus'),
        row('최종 세액', won(r.최종세액)),
        sub(r.환급납부 >= 0 ? '💙 환급액' : '🔴 추가 납부액', won(Math.abs(r.환급납부))),
    ].join('');
}

function renderTaxAdvice(r) {
    const el   = document.getElementById('taxAdvice');
    const tips = [];
    const { exp, 카드공제Result: card, 총급여 } = r;

    // 카드 조언
    if (card.deduction === 0) {
        tips.push({ icon: '💳', text: `카드 공제를 받지 못했어요. 총급여의 25% (${won(card.기준)})를 넘어야 공제가 시작돼요. 내년에는 기준 초과 후 체크카드로 전환해보세요!` });
    } else if (exp.credit > exp.debit + exp.market + exp.transit) {
        tips.push({ icon: '💳', text: `신용카드 비중이 높아요. 기준(25%) 초과분은 체크카드로 쓸수록 공제율이 2배(30%)로 늘어요.` });
    }

    // 연금저축 조언
    if ((r.추가공제.pension || 0) === 0 && (r.추가공제.irp || 0) === 0) {
        const 절세 = Math.round(4_000_000 * (총급여 <= 55_000_000 ? 0.165 : 0.132));
        tips.push({ icon: '🏦', text: `연금저축에 400만원만 넣어도 세금 ${won(절세)}을 돌려받아요! IRP 포함 시 최대 700만원까지 공제 가능합니다.` });
    } else {
        const 납입합계 = (r.추가공제.pension || 0) + (r.추가공제.irp || 0);
        if (납입합계 < 7_000_000) {
            const 추가가능 = 7_000_000 - 납입합계;
            tips.push({ icon: '🏦', text: `연금저축·IRP를 ${won(추가가능)} 더 납입하면 ${won(Math.round(추가가능 * (총급여 <= 55_000_000 ? 0.165 : 0.132)))} 추가 절세 가능해요!` });
        } else {
            tips.push({ icon: '🏦', text: `연금저축·IRP 한도(700만원)를 꽉 채우셨어요! 절세 효과 최대 👏` });
        }
    }

    // 의료비 조언
    if (exp.medical > 0 && r.의료비세액공제 === 0) {
        tips.push({ icon: '🏥', text: `의료비 ${won(exp.medical)} 지출했지만, 총급여의 3% (${won(r.의료비기준)})에 못 미쳐 공제를 못 받았어요. 안경·치과·한의원도 포함되니 내년엔 꼼꼼히 기록해두세요.` });
    } else if (r.의료비세액공제 > 0) {
        tips.push({ icon: '🏥', text: `의료비 세액공제 ${won(r.의료비세액공제)} 적용됐어요! 내년에도 영수증을 꼭 챙기세요.` });
    }

    // 전통시장 조언
    if (exp.market < 300_000) {
        tips.push({ icon: '🏪', text: `전통시장은 공제율 40%로 가장 효율적이에요. 일반 마트 대신 전통시장을 이용하면 바로 절세 효과가 나타나요!` });
    }

    // 문화비
    if (총급여 <= 70_000_000 && (exp.culture || 0) === 0) {
        tips.push({ icon: '🎭', text: `도서·신문·공연·영화·수영장도 30% 공제! 지출 탭에서 "문화/도서/공연"으로 기록하면 자동 반영돼요.` });
    }

    // 결과 요약
    if (r.환급납부 >= 0) {
        tips.push({ icon: '🎉', text: `환급 예정이에요! 보통 3~4월 급여와 함께 입금돼요. 수고하셨습니다 😊` });
    } else {
        tips.push({ icon: '📌', text: `납부 예정이에요. 연금저축·IRP를 아직 안 하셨다면 지금이라도 시작하면 납부액을 줄일 수 있어요!` });
    }

    el.innerHTML = tips.map(t =>
        `<div class="adv-item"><span class="adv-icon">${t.icon}</span><span>${t.text}</span></div>`
    ).join('');
}

// ==================== 설정 모달 ====================

function openSettings() {
    const s  = D.settings;
    const fd = s.fixedDeductions || {};
    document.getElementById('setName').value       = s.name || '';
    setManWon('setAnnual', s.annualSalary);
    updatePreview('setAnnual');
    document.getElementById('setDependents').value = s.dependents || 1;
    document.getElementById('setYear').value       = String(s.year || 2026);
    document.getElementById('set_union').value     = fd.union    || '';
    document.getElementById('set_lunch').value     = fd.lunch    || '';
    document.getElementById('set_social').value    = fd.social   || '';
    document.getElementById('set_identity').value  = fd.identity || '';
    document.getElementById('settingsModal').classList.add('open');
}
function closeSettings() {
    document.getElementById('settingsModal').classList.remove('open');
}
function saveSettings() {
    D.settings.name         = document.getElementById('setName').value.trim();
    D.settings.annualSalary = getManWon('setAnnual');
    D.settings.dependents   = parseInt(document.getElementById('setDependents').value) || 1;
    D.settings.year         = parseInt(document.getElementById('setYear').value) || 2026;
    if (!D.settings.fixedDeductions) D.settings.fixedDeductions = {};
    D.settings.fixedDeductions.union    = parseInt(document.getElementById('set_union').value)    || 0;
    D.settings.fixedDeductions.lunch    = parseInt(document.getElementById('set_lunch').value)    || 0;
    D.settings.fixedDeductions.social   = parseInt(document.getElementById('set_social').value)   || 0;
    D.settings.fixedDeductions.identity = parseInt(document.getElementById('set_identity').value) || 0;
    save();
    closeSettings();
    renderDashboard();
    renderSalaryHistory();
}

// ==================== 유틸 ====================

function getTotalGross(연도) {
    return Object.entries(D.monthlyRecords)
        .filter(([k]) => k.startsWith(연도))
        .reduce((s, [, v]) => s + (v.gross || 0), 0);
}
function emptyExp() {
    return { credit:0, debit:0, market:0, transit:0, culture:0, medical:0, education:0, insurance:0, donation:0 };
}

function getExpByType(연도str) {
    const r   = emptyExp();
    const 연도int = parseInt(연도str);
    const cur  = new Date().getFullYear();

    if (연도int >= cur) {
        // ── 당해 연도: monthlyBulk 월별 합산 ──
        for (const [month, data] of Object.entries(D.monthlyBulk || {})) {
            if (!month.startsWith(연도str) || !data) continue;
            for (const k of Object.keys(r)) r[k] += data[k] || 0;
        }
    } else {
        // ── 이전 연도: annualBulk 연간 합산 ──
        const annual = (D.annualBulk || {})[연도str] || {};
        for (const k of Object.keys(r)) r[k] = annual[k] || 0;
    }
    return r;
}

// ==================== 이벤트 ====================

document.addEventListener('DOMContentLoaded', () => {
    // 탭
    document.querySelectorAll('.nav-item').forEach(btn =>
        btn.addEventListener('click', () => showTab(btn.dataset.tab))
    );

    // 빠른 이동 (홈 탭은 현재 없으나 혹시 추가될 경우 대비)
    document.querySelectorAll('[data-go]').forEach(btn =>
        btn.addEventListener('click', () => showTab(btn.dataset.go))
    );

    // 만원 칩 (모든 chip 버튼 공통 처리)
    document.querySelectorAll('.chip').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.dataset.target;
            const val      = btn.dataset.val;
            if (!targetId || !val) return;
            document.getElementById(targetId).value = val;
            updatePreview(targetId);
            // 활성 칩 표시
            document.querySelectorAll(`.chip[data-target="${targetId}"]`).forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
        });
    });

    // 미리보기 (입력 이벤트)
    ['salaryGross', 'setAnnual', 'taxPension', 'taxIRP'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('input', () => {
            updatePreview(id);
            document.querySelectorAll(`.chip[data-target="${id}"]`).forEach(c => c.classList.remove('active'));
        });
    });

    // 설정
    document.getElementById('settingsBtn').addEventListener('click', openSettings);
    document.getElementById('closeSettings').addEventListener('click', closeSettings);
    document.getElementById('cancelSettings').addEventListener('click', closeSettings);
    document.getElementById('saveSettings').addEventListener('click', saveSettings);
    document.getElementById('settingsModal').addEventListener('click', e => {
        if (e.target === e.currentTarget) closeSettings();
    });

    // 월급
    document.getElementById('btnAddSalary').addEventListener('click', addSalaryRecord);
    document.getElementById('salaryGross').addEventListener('keydown', e => { if (e.key === 'Enter') addSalaryRecord(); });

    // 직접수정 토글
    document.getElementById('overrideToggleBtn').addEventListener('click', () => {
        const fields = document.getElementById('overrideFields');
        const btn    = document.getElementById('overrideToggleBtn');
        const open   = fields.style.display === 'none';
        fields.style.display = open ? 'block' : 'none';
        btn.textContent = open
            ? '📝 급여명세서와 금액이 다른 경우 직접 수정 ▲'
            : '📝 급여명세서와 금액이 다른 경우 직접 수정 ▼';
    });
    document.getElementById('btnApplyOverride').addEventListener('click', applyOverride);
    document.getElementById('btnResetOverride').addEventListener('click', resetOverride);

    // 지출 — 월별 저장
    document.getElementById('btnSaveMonthly').addEventListener('click', saveMonthlyBulk);
    // 지출 — 연간 저장
    document.getElementById('btnSaveAnnual').addEventListener('click', saveAnnualBulk);

    // 연말정산
    document.getElementById('btnCalcTax').addEventListener('click', runTaxCalc);

    // 기본값
    document.getElementById('salaryMonth').value = thisMonthStr();

    // 초기 렌더
    renderDashboard();
    renderSalaryHistory();
    renderExpenses();

    // 최초 방문 시 설정 자동 열기
    if (!D.settings.name && D.settings.annualSalary === 0) {
        setTimeout(openSettings, 500);
    }
});
