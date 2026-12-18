import { getLocale, type Locale } from "../i18n.js";
import { richTextToPlainText, THEME_ILLUSTRATION_IDS, type MindmapTopic, type ThemeIllustrationId } from "../model/document.js";

function artwork(
  zh: string, traditional: string, en: string, ja: string, ko: string,
  es: string, fr: string, de: string, pt: string, ru: string, aliases: string,
) {
  const labels: Record<Locale, string> = { zh, "zh-TW": traditional, en, ja, ko, es, fr, de, pt, ru };
  return { labels, aliases };
}

const library = {
  sketchbook: artwork("手账", "手帳", "Journal", "手帳", "일기", "Diario", "Carnet", "Tagebuch", "Diário", "Дневник",
    "日记|日記|随笔|隨筆|sketchbook|diary|journaling|日誌|일지"),
  calendar: artwork("日历", "日曆", "Calendar", "カレンダー", "달력", "Calendario", "Calendrier", "Kalender", "Calendário", "Календарь",
    "约定|約定|日程|排期|计划|計畫|规划|規劃|行程|日期|计划表|agenda|schedule|planning|plan|plans|dates|予定|일정|план"),
  coffee: artwork("咖啡", "咖啡", "Coffee", "コーヒー", "커피", "Café", "Café", "Kaffee", "Café", "Кофе",
    "早餐|下午茶|早饭|早飯|餐饮|美食|休息|breakfast|cafe|lunch|tea|food|break|朝食|아침 식사|desayuno|petit déjeuner|frühstück|завтрак"),
  plane: artwork("纸飞机", "紙飛機", "Paper plane", "紙飛行機", "종이비행기", "Avión de papel", "Avion en papier", "Papierflieger", "Avião de papel", "Самолётик",
    "来信|來信|旅行|旅程|航班|邮件|郵件|机票|機票|出行|travel|trip|flight|mail|letters|vacation|flights|旅行|여행|viaje|voyage|reise|viagem|путешествие"),
  satchel: artwork("公文包", "公事包", "Satchel", "かばん", "가방", "Maletín", "Sacoche", "Aktentasche", "Pasta", "Портфель",
    "工作|职业|職業|面试|面試|事业|事業|工作坊|business|career|work|job|interview|briefcase|office|仕事|업무|trabajo|travail|arbeit|trabalho|работа"),
  camera: artwork("相机", "相機", "Camera", "カメラ", "카메라", "Cámara", "Appareil photo", "Kamera", "Câmera", "Камера",
    "拍照|摄影|攝影|照片|街角旅行|影像|录像|影片|photo|photos|photography|video|写真|사진|fotos|fotografía|fotografie|фото"),
  sprout: artwork("新芽", "新芽", "Sprout", "芽生え", "새싹", "Brote", "Pousse", "Keimling", "Broto", "Росток",
    "习惯|習慣|成长|成長|养成|花园|花園|环保|環保|habit|habits|growth|garden|gardening|sustainability|習慣|습관|crecimiento|croissance|wachstum|crescimento|рост"),
  target: artwork("目标", "目標", "Target", "目標", "목표", "Objetivo", "Objectif", "Ziel", "Meta", "Цель",
    "目的|愿景|願景|指标|指標|战略|戰略|goal|goals|targets|objectives|vision|strategy|okr|okrs|kpi|objetivos|objectifs|ziele|metas|цели"),
  bulb: artwork("灯泡", "燈泡", "Light bulb", "電球", "전구", "Bombilla", "Ampoule", "Glühbirne", "Lâmpada", "Лампочка",
    "灵感|靈感|想法|创意|創意|思路|创新|創新|头脑风暴|腦力激盪|idea|ideas|insight|insights|inspiration|brainstorm|brainstorming|innovation|アイデア|아이디어|idée|idées|ideen|ideias|идеи"),
  checklist: artwork("清单", "清單", "Checklist", "チェックリスト", "체크리스트", "Lista", "Liste", "Checkliste", "Lista", "Список",
    "任务|任務|待办|待辦|准备|準備|行动|行動|步骤|步驟|出发前|出發前|task|tasks|todo|to do|actions|next steps|before heading out|出発前|출발 전|antes de salir|avant de partir|vor dem aufbruch|antes de sair|перед выходом"),
  chart: artwork("图表", "圖表", "Chart", "グラフ", "차트", "Gráfico", "Graphique", "Diagramm", "Gráfico", "График",
    "数据|數據|统计|統計|分析|趋势|趨勢|业绩|業績|营收|metrics|results|analytics|analysis|data|sales|charts|statistics|データ|데이터|datos|données|daten|dados|данные"),
  coins: artwork("金币", "金幣", "Coins", "コイン", "동전", "Monedas", "Pièces", "Münzen", "Moedas", "Монеты",
    "预算|預算|成本|开支|開支|财务|財務|资金|資金|费用|費用|收入|理财|理財|价格|價格|budget|money|finance|funding|pricing|price|cost|costs|expenses|savings|予算|예산|presupuesto|finanzen|orçamento|бюджет"),
  team: artwork("团队", "團隊", "Team", "チーム", "팀", "Equipo", "Équipe", "Team", "Equipe", "Команда",
    "协作|協作|合作|伙伴|夥伴|人员|人員|会议|會議|成员|成員|家人|朋友|people|family|friends|partners|collaboration|teams|meeting|members|会議|회의|equipo|réunion|equipe|команды"),
  laptop: artwork("电脑", "電腦", "Laptop", "パソコン", "노트북", "Portátil", "Ordinateur", "Laptop", "Computador", "Ноутбук",
    "编程|程式|代码|代碼|开发|開發|技术|技術|软件|軟體|网络|網路|computer|coding|code|software|development|tech|website|web|app|開発|개발|código|technik|код"),
  book: artwork("书本", "書本", "Book", "書籍", "책", "Libro", "Livre", "Buch", "Livro", "Книга",
    "学习|學習|读书|讀書|阅读|閱讀|课程|課程|知识|知識|教材|复习|複習|考试|考試|books|study|learning|education|reading|read|course|school|exam|読書|学習|학습|estudio|études|lernen|estudo|учёба"),
  palette: artwork("调色板", "調色盤", "Palette", "パレット", "팔레트", "Paleta", "Palette", "Palette", "Paleta", "Палитра",
    "设计|設計|美术|美術|配色|颜色|顏色|绘画|繪畫|海报|海報|插画|插畫|art|design|painting|drawing|colors|colours|poster|illustration|デザイン|디자인|diseño|gestaltung|дизайн"),
  music: artwork("音乐", "音樂", "Music", "音楽", "음악", "Música", "Musique", "Musik", "Música", "Музыка",
    "演出|乐器|樂器|歌曲|声音|聲音|播放|录音|錄音|播客|songs|song|audio|sound|concert|podcast|playlist|guitar|ライブ|공연"),
  heart: artwork("爱心", "愛心", "Heart", "ハート", "하트", "Corazón", "Cœur", "Herz", "Coração", "Сердце",
    "健康|关怀|關懷|喜爱|喜愛|感谢|感謝|心情|运动|運動|幸福|情绪|情緒|health|love|wellbeing|wellness|fitness|exercise|thanks|gratitude|mood|건강|salud|santé|gesundheit|saúde|здоровье"),
  clock: artwork("时钟", "時鐘", "Clock", "時計", "시계", "Reloj", "Horloge", "Uhr", "Relógio", "Часы",
    "时间|時間|时长|時長|期限|截止|进度|進度|time|timing|deadline|timeline|duration|hours|시간|tiempo|temps|zeit|tempo|время"),
  tools: artwork("工具", "工具", "Tools", "ツール", "도구", "Herramientas", "Outils", "Werkzeug", "Ferramentas", "Инструменты",
    "方法|维护|維護|修复|修復|设备|設備|资源|資源|装备|裝備|tool|equipment|maintenance|repair|build|resources|setup|道具|장비"),
  search: artwork("放大镜", "放大鏡", "Magnifier", "虫眼鏡", "돋보기", "Lupa", "Loupe", "Lupe", "Lupa", "Лупа",
    "搜索|搜尋|查找|研究|调研|調研|调查|調查|探索|发现|發現|review|search|research|explore|discovery|survey|findings|調査|연구|investigación|recherche|forschung|pesquisa|исследование"),
  medal: artwork("奖章", "獎章", "Medal", "メダル", "메달", "Medalla", "Médaille", "Medaille", "Medalha", "Медаль",
    "成就|里程碑|成果|奖励|獎勵|比赛|比賽|胜利|勝利|完成|milestone|milestones|success|achievement|achievements|awards|wins|winner|done|達成|성과|éxito|succès|erfolg|sucesso|успех"),
  summit: artwork("山峰", "山峰", "Summit", "山頂", "산봉우리", "Cumbre", "Sommet", "Gipfel", "Cume", "Вершина",
    "山野|登山|爬山|高山|徒步|户外|戶外|远足|遠足|自然手帳|自然|hike|hiking|outdoors|mountain|mountains|field notes|nature|등산|자연 수첩|diario de campo|randonnée|naturtagebuch|caderno de campo|полевой дневник"),
  compass: artwork("指南针", "指南針", "Compass", "コンパス", "나침반", "Brújula", "Boussole", "Kompass", "Bússola", "Компас",
    "路线|路線|方向|导航|導航|路径|路徑|小径|小徑|路线图|地图|地圖|trail|trails|route|map|navigation|roadmap|森の小道|숲길|senda|sentier|waldweg|trilha|тропа"),
  tent: artwork("帐篷", "帳篷", "Tent", "テント", "텐트", "Tienda de campaña", "Tente", "Zelt", "Barraca", "Палатка",
    "露营|露營|营地|營地|野营|野營|camp|camping|campsite|キャンプ|야영지|캠핑|campamento|bivouac|zeltplatz|acampamento|стоянка"),
  canoe: artwork("独木舟", "獨木舟", "Canoe", "カヌー", "카누", "Canoa", "Canoë", "Kanu", "Canoa", "Каноэ",
    "划船|皮划艇|湖泊|沿湖|環湖|河流|漂流|lake|river|boat|kayak|paddling|湖を|호수|lago|lac|seerunde|озера"),
  meadow: artwork("花草", "花草", "Wildflowers", "草花", "들꽃", "Flores", "Fleurs", "Blumen", "Flores", "Цветы",
    "花朵|野花|植物|花卉|草地|meadow|flower|flowers|plants|plant|botanical|식물|plantas|plantes|pflanzenskizzen|растений"),
  binoculars: artwork("双筒镜", "雙筒鏡", "Binoculars", "双眼鏡", "쌍안경", "Prismáticos", "Jumelles", "Fernglas", "Binóculos", "Бинокль",
    "观鸟|觀鳥|寻鸟|尋鳥|鸟鸣|鳥鳴|bird|birds|birdsong|birding|wildlife|鳥の声|새소리|aves|oiseaux|vogelstimmen|птиц"),
  cabin: artwork("木屋", "木屋", "Cabin", "山小屋", "오두막", "Cabaña", "Chalet", "Hütte", "Cabana", "Домик",
    "回家|住宿|酒店|房子|家庭|home|house|hotel|lodging|帰宅|집에|de vuelta|au retour|daheim|de volta|дома"),
  saturn: artwork("土星", "土星", "Saturn", "土星", "토성", "Saturno", "Saturne", "Saturn", "Saturno", "Сатурн",
    "星空|星际|星際|观星|觀星|星球|行星|太空|宇宙|天文|space|planet|planets|astronomy|stargazing|night sky|galaxy|밤하늘|우주|noche de estrellas|belle étoile|sternen|noite de estrelas|звёздами"),
  rocket: artwork("火箭", "火箭", "Rocket", "ロケット", "로켓", "Cohete", "Fusée", "Rakete", "Foguete", "Ракета",
    "发射|發射|上线|上線|发布|發布|启动|啟動|起飞|起飛|创业|創業|launch|release|startup|kickoff|lift off|打ち上げ|발사|lanzamiento|lancement|startschuss|lançamento|запуск"),
  moon: artwork("月亮", "月亮", "Moon", "月のスケッチ", "달", "Luna", "Lune", "Mond", "Lua", "Луна",
    "月相|月球|月光|月食|lunar|moonlight|月面|mondskizze|луны"),
  satellite: artwork("卫星", "衛星", "Satellite", "人工衛星", "위성", "Satélite", "Satellite", "Satellit", "Satélite", "Спутник",
    "移动的光点|移動的光點|轨道|軌道|空间站|太空站|orbit|satellites|moving lights|動く光|움직이는 빛|luces móviles|lueurs mobiles|bewegte lichter|luzes em movimento|движущиеся огни"),
  comet: artwork("彗星", "彗星", "Comet", "彗星", "혜성", "Cometa", "Comète", "Komet", "Cometa", "Комета",
    "流星|meteor|meteors|shooting star|流れ星|별똥별|estrella fugaz|étoile filante|sternschnuppe|estrela cadente|метеор"),
  telescope: artwork("望远镜", "望遠鏡", "Telescope", "望遠鏡", "망원경", "Telescopio", "Télescope", "Teleskop", "Telescópio", "Телескоп",
    "目镜|目鏡|eyepiece|ocular|oculaire|okular|окуляре"),
  constellation: artwork("星座", "星座", "Constellation", "星座", "별자리", "Constelación", "Constellation", "Sternbild", "Constelação", "Созвездие",
    "星图|星圖|星星|constellations|stars|constelaciones|sternbilder|constelações|созвездия"),
} satisfies Record<ThemeIllustrationId, ReturnType<typeof artwork>>;

export function getIllustrationLabel(id: ThemeIllustrationId, locale: Locale = getLocale()): string {
  return library[id].labels[locale];
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const generalTerms = new Set([
  "计划", "計畫", "规划", "規劃", "行程", "日程", "时间", "時間", "工作", "清单", "清單", "准备", "準備",
  "plan", "plans", "planning", "schedule", "agenda", "time", "work", "checklist", "予定", "일정", "план",
]);
const keywords = THEME_ILLUSTRATION_IDS.flatMap(id => {
  const { labels, aliases } = library[id];
  return [...new Set([...Object.values(labels), ...aliases.split("|")].map(normalize))].map(word => ({
    id, word, general: generalTerms.has(word),
    match: /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word) ? word : ` ${word} `,
  }));
}).sort((first, second) => Number(first.general) - Number(second.general) || second.word.length - first.word.length);
const fallbackBranches = ["calendar", "coffee", "plane", "satchel", "camera", "sprout"] as const;

export function searchIllustrations(query: string): readonly ThemeIllustrationId[] {
  const term = normalize(query);
  if (!term) return THEME_ILLUSTRATION_IDS;
  const phrase = ` ${term} `;
  const matches = new Set<ThemeIllustrationId>();
  for (const { id, match } of keywords) if (phrase.includes(match)) matches.add(id);
  for (const { id, word } of keywords) if (word.includes(term)) matches.add(id);
  return [...matches];
}

export function suggestIllustration(topic: MindmapTopic, branchIndex?: number): ThemeIllustrationId {
  const title = ` ${normalize(richTextToPlainText(topic.title))} `;
  const match = keywords.find(item => title.includes(item.match));
  if (match) return match.id;
  return branchIndex === undefined ? "sketchbook" : fallbackBranches[branchIndex % fallbackBranches.length];
}
