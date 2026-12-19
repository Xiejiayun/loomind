import { categories, catalogJson } from "../generated/illustrations/catalog.js";
import { emojiIds } from "../generated/illustrations/emoji.js";
import { fluentIds } from "../generated/illustrations/ids.js";
import { getLocale, type Locale } from "../i18n.js";
import { fnv1aSeed } from "../layout/svg-paths.js";
import {
  JOURNAL_ILLUSTRATION_IDS, richTextToPlainText, THEME_ILLUSTRATION_IDS,
  type FluentIllustrationId, type JournalIllustrationId, type MindmapTopic, type ThemeIllustrationId,
} from "../model/document.js";
import { isFluentIllustration } from "./illustration-data.js";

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
    "约定|約定|日程|排期|计划|計畫|规划|規劃|行程|日期|计划表|课表|課表|排课|排課|时间表|時間表|agenda|schedule|timetable|class schedule|planning|plan|plans|dates|予定|時間割|일정|시간표|план"),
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
    "目的|愿景|願景|指标|指標|战略|戰略|策略|goal|goals|targets|objectives|vision|strategy|okr|okrs|kpi|objetivos|objectifs|ziele|metas|цели"),
  bulb: artwork("灯泡", "燈泡", "Light bulb", "電球", "전구", "Bombilla", "Ampoule", "Glühbirne", "Lâmpada", "Лампочка",
    "灵感|靈感|想法|创意|創意|思路|创新|創新|头脑风暴|腦力激盪|idea|ideas|insight|insights|inspiration|brainstorm|brainstorming|innovation|アイデア|아이디어|idée|idées|ideen|ideias|идеи"),
  checklist: artwork("清单", "清單", "Checklist", "チェックリスト", "체크리스트", "Lista", "Liste", "Checkliste", "Lista", "Список",
    "任务|任務|待办|待辦|准备|準備|行动|行動|步骤|步驟|项目管理|專案管理|执行方案|執行方案|出发前|出發前|task|tasks|todo|to do|actions|project management|next steps|before heading out|出発前|출발 전|antes de salir|avant de partir|vor dem aufbruch|antes de sair|перед выходом"),
  chart: artwork("图表", "圖表", "Chart", "グラフ", "차트", "Gráfico", "Graphique", "Diagramm", "Gráfico", "График",
    "数据|數據|统计|統計|分析|趋势|趨勢|业绩|業績|营收|复盘|復盤|回顾|回顧|retrospective|progress review|weekly review|metrics|results|analytics|analysis|data|sales|charts|statistics|データ|데이터|datos|données|daten|dados|данные"),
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
    "演出|乐器|樂器|歌曲|声音|聲音|播放|录音|錄音|播客|songs|song|audio|sound|concert|podcast|playlist|ライブ|공연"),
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
} satisfies Record<JournalIllustrationId, ReturnType<typeof artwork>>;

type FluentEntry = { category: string; labels: Record<Locale, string>; tags: string };
let fluentCatalog: Record<FluentIllustrationId, FluentEntry> | undefined;

function getFluentCatalog(): Record<FluentIllustrationId, FluentEntry> {
  return fluentCatalog ??= JSON.parse(catalogJson);
}

export function getIllustrationLabel(id: ThemeIllustrationId, locale: Locale = getLocale()): string {
  return isFluentIllustration(id) ? getFluentCatalog()[id].labels[locale] : library[id].labels[locale];
}

export function getIllustrationCategories(locale: Locale = getLocale()) {
  return [
    { id: "journal", label: getIllustrationLabel("sketchbook", locale) },
    ...Object.entries(categories).map(([id, labels]) => ({ id, label: labels[locale] })),
  ];
}

export function illustrationFromEmoji(value: unknown): ThemeIllustrationId | undefined {
  if (typeof value !== "string" || value.length > 24) return;
  const emoji = value.trim().replace(/[\uFE0F\p{Emoji_Modifier}]/gu, "");
  if (Object.hasOwn(emojiIds, emoji)) return emojiIds[emoji];
}

const concepts: Partial<Record<FluentIllustrationId, string>> = {
  "fluent-robot": "人工智能|人工智慧|机器学习|機器學習|深度学习|深度學習|大模型|生成式 AI|智能体|智能體|AI|LLM|GPT|artificial intelligence|machine learning|deep learning|robotics|人工知能|인공지능|inteligencia artificial|intelligence artificielle|künstliche intelligenz|inteligência artificial|искусственный интеллект",
  "fluent-brain": "大脑|大腦|脑科学|神经科学|心理|认知|認知|记忆力|思维|思維|neuroscience|cognition|memory|psychology|mental health",
  "fluent-dna": "基因|遗传|遺傳|双螺旋|雙螺旋|生物技术|生物技術|genetics|genome|genomics|genes|biotechnology|double helix",
  "fluent-microscope": "生物|细胞|細胞|微观|微觀|biology|cells|microbiology",
  "fluent-test-tube": "化学|化學|实验|實驗|chemistry|experiment|experiments|laboratory",
  "fluent-atom-symbol": "物理|量子|physics|quantum",
  "fluent-stethoscope": "医疗|醫療|医学|醫學|诊断|診斷|体检|體檢|medicine|healthcare|diagnosis|medical",
  "fluent-school": "教育|教学|教學|教师|教師|老师|老師|课堂|課堂|校园|校園|teacher|teachers|teaching|classroom|campus",
  "fluent-graduation-cap": "毕业|畢業|大学|大學|高考|学位|學位|学生|學生|graduation|college|university|degree|student|students",
  "fluent-locked": "隐私|隱私|加密|密码|密碼|privacy|encryption|password|passwords",
  "fluent-shield": "安全|防护|防護|保障|security|safety|cybersecurity|protection",
  "fluent-warning": "风险|風險|警告|注意事项|注意事項|risk|risks|caution",
  "fluent-red-question-mark": "疑问|疑問|问答|問答|常见问题|常見問題|faq|faqs|open questions|questions and answers",
  "fluent-cloud": "云计算|雲端運算|云服务|雲服務|cloud computing|cloud services",
  "fluent-gear": "自动化|自動化|机械|機械|设置|設定|automation|settings|configuration|engineering",
  "fluent-mobile-phone": "手机|手機|移动端|行動裝置|smartphone|mobile|phone|android|ios",
  "fluent-video-game": "游戏|遊戲|电竞|電競|gaming|games|game design",
  "fluent-package": "库存|庫存|仓储|倉儲|包装|包裝|inventory|packaging|warehouse",
  "fluent-delivery-truck": "物流|配送|快递|快遞|供应链|供應鏈|logistics|shipping|delivery|supply chain",
  "fluent-shopping-cart": "购物|購物|采购|採購|电商|電商|零售|shopping|retail|ecommerce|e commerce",
  "fluent-credit-card": "支付|付款|结账|結帳|payment|payments|checkout|billing",
  "fluent-megaphone": "营销|行銷|推广|推廣|宣传|宣傳|广告|廣告|marketing|promotion|advertising",
  "fluent-bust-in-silhouette": "用户画像|使用者画像|目标用户|目标客户|目标受众|目標受眾|persona|personas|target audience",
  "fluent-speech-balloon": "用户体验|使用者體驗|用户反馈|客户反馈|客服|访谈|訪談|user experience|ux|feedback|customer service",
  "fluent-chart-increasing": "营收|營收|盈利|销售额|銷售額|业绩|業績|revenue|profit|sales growth",
  "fluent-factory": "制造业|製造業|生产线|生產線|工业|工業|manufacturing|production line|industry",
  "fluent-building-construction": "建筑|建築|施工|architecture|construction",
  "fluent-balance-scale": "法律|法规|法規|合规|合規|公平|law|legal|compliance|justice",
  "fluent-handshake": "合作伙伴|合作夥伴|商务合作|谈判|談判|partnership|negotiation|agreement",
  "fluent-recycling-symbol": "回收|循环经济|循環經濟|低碳|减排|減排|可持续|永續|recycling|carbon reduction",
  "fluent-thermometer": "气候|氣候|气温|氣溫|变暖|暖化|climate|global warming|temperature",
  "fluent-sun-behind-cloud": "天气|天氣|气象|氣象|weather|forecast|天気|날씨",
  "fluent-cloud-with-snow": "冬季天气|冬季天氣|降雪|雨雪|暴雪|雪天|winter weather|snowfall|snowstorm|blizzard",
  "fluent-snowflake": "冬季|冬天|冰雪|严寒|嚴寒|低温|低溫|winter|frost|freezing",
  "fluent-battery": "储能|儲能|电量|電量|续航|續航|energy storage|battery life",
  "fluent-soccer-ball": "足球|世界杯|世界盃|football|soccer|world cup",
  "fluent-basketball": "篮球|籃球|NBA|basketball",
  "fluent-person-running": "跑步|晨跑|慢跑|长跑|長跑|马拉松|馬拉松|有氧|心肺耐力|running|jogging|marathon|cardio|aerobic|aerobics|有酸素|유산소",
  "fluent-person-lifting-weights": "健身|体能|體能|力量训练|力量訓練|举铁|舉鐵|负重|負重|workout|fitness|conditioning|weightlifting|strength training|weight training",
  "fluent-flexed-biceps": "力量|肌力|增肌|抗阻|核心训练|核心訓練|俯卧撑|伏地挺身|strength|muscles|resistance training|push ups|筋力|근력",
  "fluent-person-in-lotus-position": "冥想|瑜伽|瑜珈|正念|拉伸|伸展|meditation|mindfulness|yoga|stretching",
  "fluent-person-in-bed": "早睡|睡眠|作息|失眠|sleep|bedtime|insomnia",
  "fluent-stopwatch": "计时|計時|间歇训练|間歇訓練|配速|interval training|pacing|hiit",
  "fluent-green-salad": "营养|營養|饮食|飲食|nutrition|diet|healthy eating",
  "fluent-airplane": "飞机|飛機|航空|机场|機場|airport|aviation|airplane",
  "fluent-high-speed-train": "高铁|高鐵|铁路|鐵路|railway|high speed rail",
  "fluent-vertical-traffic-light": "交通|通勤|路况|路況|traffic|transportation|commute",
  "fluent-beach-with-umbrella": "海滩|海灘|沙滩|沙灘|海边|海邊|beach|seaside",
  "fluent-globe-showing-asia-australia": "地球|全球|地理|全球化|earth|geography|globalization",
  "fluent-water-wave": "海洋|海浪|海水|ocean|waves|sea",
  "fluent-sauropod": "恐龙|恐龍|dinosaur|dinosaurs",
  "fluent-paw-prints": "宠物|寵物|pet|pets",
  "fluent-cat": "猫咪|貓咪|小猫|小貓|cats|kitten|kittens",
  "fluent-dog": "狗狗|小狗|犬类|犬類|dogs|puppy|puppies",
};

const eastern = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const generalTerms = new Set([
  "计划", "計畫", "规划", "規劃", "行程", "日程", "时间", "時間", "工作", "清单", "清單", "准备", "準備",
  "plan", "plans", "planning", "schedule", "agenda", "time", "work", "checklist", "予定", "일정", "план",
]);
const broadTerms = new Set([
  "学习", "學習", "研究", "探索", "分析", "数据", "數據", "知识", "知識", "设计", "設計", "比赛", "比賽", "运动", "運動",
  "教育", "课程", "課程", "早餐", "餐饮", "美食", "education", "course", "breakfast", "food", "lunch",
  "冬季", "冬天", "winter", "复盘", "復盤", "回顾", "回顧", "retrospective",
  "study", "learning", "research", "explore", "analysis", "data", "design", "exercise", "review", "overview",
]);
const ambiguousTags = new Set([
  "中心", "周末", "週末", "训练", "訓練", "秋天", "记录", "記錄", "人物", "速度", "方向", "阶段", "階段", "节奏", "節奏",
  "class", "test", "second", "made", "with", "more", "weekend", "person", "move", "fast", "quick", "position",
]);
const strength = { tag: 1, general: 2, alias: 3, keyword: 4, literal: 5, concept: 6, emoji: 7 };
type Candidate = { id: ThemeIllustrationId; weight: number };
let keywords: { index: Map<string, Candidate[]>; tags: Map<string, FluentIllustrationId[]> } | undefined;

function getKeywords() {
  if (keywords) return keywords;
  const index = new Map<string, Candidate[]>();
  const tags = new Map<string, FluentIllustrationId[]>();
  function add(id: ThemeIllustrationId, terms: string[], weight: number) {
    for (const term of terms) {
      const word = normalize(term);
      if (!word) continue;
      const list = index.get(word) ?? [];
      const priority = generalTerms.has(word) || id === "sketchbook" || id === "fluent-notebook"
        ? Math.min(strength.general, weight) : broadTerms.has(word) ? Math.min(strength.alias, weight) : weight;
      const current = list.find(item => item.id === id);
      if (current) current.weight = Math.max(current.weight, priority);
      else list.push({ id, weight: priority });
      index.set(word, list);
    }
  }
  for (const id of JOURNAL_ILLUSTRATION_IDS) {
    add(id, Object.values(library[id].labels), strength.literal);
    add(id, library[id].aliases.split("|"), strength.literal);
  }
  const catalog = getFluentCatalog();
  for (const id of fluentIds) {
    add(id, Object.values(catalog[id].labels), strength.literal);
    if (concepts[id]) add(id, concepts[id].split("|"), strength.concept);
    for (const tag of catalog[id].tags.split("|")) {
      if (!tag) continue;
      const ids = tags.get(tag);
      if (ids) ids.push(id);
      else tags.set(tag, [id]);
    }
  }
  keywords = { index, tags };
  return keywords;
}

function rankedMatches(text: string, search = false) {
  const scores = new Map<ThemeIllustrationId, number>();
  const term = normalize(text);
  for (const [emoji] of text.matchAll(/\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*/gu)) {
    const id = illustrationFromEmoji(emoji);
    if (id) scores.set(id, strength.emoji * 100);
  }
  if (term) {
    const { index, tags } = getKeywords();
    const prefixOnly = term.length < 3 && !eastern.test(term);
    function match(word: string) {
      const candidates = index.get(word);
      const bonus = (word === term ? 40 : 0) + Math.min(word.length, 32);
      if (candidates) {
        for (const { id, weight } of candidates) {
          scores.set(id, Math.max(weight * 100 + bonus, scores.get(id) ?? 0));
        }
      }
      const tagged = tags.get(word);
      if (!tagged) return;
      if (!candidates && tagged.length === 1 && word.length >= (eastern.test(word) ? 2 : 4) && !ambiguousTags.has(word)) {
        const id = tagged[0];
        scores.set(id, Math.max(strength.keyword * 100 + bonus, scores.get(id) ?? 0));
      } else if (search && word === term && !(prefixOnly && candidates)) {
        for (const id of tagged) if (!scores.has(id)) scores.set(id, strength.tag * 100);
      }
    }
    match(term);
    const words = term.replace(/[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]+/gu, " $& ").trim().split(/ +/);
    for (let start = 0; start < words.length; start++) {
      const word = words[start];
      if (words.length > 1 && (word.length > 1 || eastern.test(word))) match(word);
      for (let end = start + 2; end <= Math.min(words.length, start + 5); end++) match(words.slice(start, end).join(" "));
      if (!eastern.test(word)) continue;
      for (let offset = 0; offset < word.length; offset++) {
        for (let length = 2; length <= Math.min(12, word.length - offset); length++) match(word.slice(offset, offset + length));
      }
    }
    if (search && !(prefixOnly && scores.size)) {
      const catalog = getFluentCatalog();
      for (const id of fluentIds) {
        if (scores.has(id)) continue;
        if (catalog[id].tags.includes(prefixOnly ? `|${term}` : term)) scores.set(id, strength.tag);
      }
      for (const [word, candidates] of index) {
        if (prefixOnly ? !word.startsWith(term) : !word.includes(term)) continue;
        for (const { id, weight } of candidates) {
          scores.set(id, Math.max(scores.get(id) ?? 0, weight + (word.startsWith(term) ? 10 : 0)));
        }
      }
    }
  }
  return [...scores].sort((first, second) => second[1] - first[1]);
}

const stationery = [
  "fluent-bookmark", "fluent-pencil", "fluent-notebook", "fluent-pushpin", "fluent-crayon",
  "fluent-memo", "fluent-fountain-pen", "fluent-bookmark-tabs", "fluent-open-file-folder",
] as const satisfies readonly ThemeIllustrationId[];

const relatedSubjects: readonly ThemeIllustrationId[][] = [
  ["fluent-person-running", "fluent-running-shoe", "fluent-stopwatch", "fluent-person-biking", "fluent-person-swimming", "medal"],
  ["fluent-person-lifting-weights", "fluent-flexed-biceps", "fluent-stopwatch", "fluent-person-running", "fluent-person-in-lotus-position", "heart"],
  ["calendar", "fluent-tear-off-calendar", "clock", "checklist", "fluent-alarm-clock", "fluent-spiral-notepad"],
  ["chart", "fluent-chart-increasing", "fluent-chart-decreasing", "search", "target", "checklist"],
  ["fluent-robot", "fluent-brain", "fluent-technologist", "laptop", "fluent-gear", "fluent-desktop-computer"],
  ["fluent-dna", "fluent-microscope", "fluent-scientist", "fluent-test-tube", "fluent-atom-symbol"],
  ["fluent-school", "fluent-graduation-cap", "book", "fluent-notebook", "fluent-backpack", "fluent-pencil"],
];

export function searchIllustrations(query: string, category?: string): readonly ThemeIllustrationId[] {
  const results = query.trim() ? rankedMatches(query, true).map(([id]) => id) : THEME_ILLUSTRATION_IDS;
  if (!category) return results;
  return results.filter(id => (isFluentIllustration(id) ? getFluentCatalog()[id].category : "journal") === category);
}

function matchSubject(topic: MindmapTopic, matches: ReturnType<typeof rankedMatches>): ThemeIllustrationId | undefined {
  const title = matches[0];
  if (title && topic.illustrationHint && matches.some(([id, score]) =>
    id === topic.illustrationHint && Math.floor(score / 100) === Math.floor(title[1] / 100))) return topic.illustrationHint;
  if (title && title[1] >= strength.literal * 100) return title[0];
  if (topic.illustrationHint) return topic.illustrationHint;
  const context = rankedMatches([topic.subtitle, ...(topic.labels ?? [])].join(" "))[0];
  if (context && context[1] >= strength.alias * 100) return context[0];
  if (topic.children.length >= 2) {
    const sample = topic.children.slice(0, 8);
    const votes = new Map<ThemeIllustrationId, number>();
    for (const child of sample) {
      const match = rankedMatches(richTextToPlainText(child.title))[0];
      if (!match || match[1] < strength.keyword * 100) continue;
      const count = (votes.get(match[0]) ?? 0) + 1;
      if (count > sample.length / 2) return match[0];
      votes.set(match[0], count);
    }
  }
  return title?.[0];
}

function pickArtwork(topic: MindmapTopic, branchIndex?: number) {
  const text = richTextToPlainText(topic.title);
  const matches = rankedMatches(text);
  const subject = matchSubject(topic, matches);
  const suggested = subject ?? (branchIndex === undefined ? "sketchbook" : stationery[(fnv1aSeed(normalize(text)) >>> 1) % stationery.length]);
  return { suggested, matches, isFallback: !subject };
}

export function suggestIllustration(topic: MindmapTopic, branchIndex?: number): ThemeIllustrationId {
  return pickArtwork(topic, branchIndex).suggested;
}

export function getIllustrationSuggestions(topic: MindmapTopic, branchIndex?: number) {
  const { suggested, matches, isFallback } = pickArtwork(topic, branchIndex);
  const related = new Set<ThemeIllustrationId>();
  if (topic.illustrationHint) related.add(topic.illustrationHint);
  for (const [id, score] of matches) if (score >= strength.alias * 100) related.add(id);
  const context = [topic.subtitle, ...(topic.labels ?? []), ...topic.children.slice(0, 8).map(child => richTextToPlainText(child.title))];
  for (const text of context) {
    if (!text) continue;
    const match = rankedMatches(text)[0];
    if (match && match[1] >= strength.literal * 100) related.add(match[0]);
  }
  const groups = isFallback ? [stationery] : relatedSubjects.filter(group => group.includes(suggested));
  const options = groups.length ? groups.flat() : relatedByTag(suggested);
  for (const id of options) related.add(id);
  related.delete(suggested);
  return { suggested, isFallback, related: [...related].slice(0, 12) };
}

function relatedByTag(suggested: ThemeIllustrationId) {
  const { tags } = getKeywords();
  const terms = isFluentIllustration(suggested)
    ? getFluentCatalog()[suggested].tags.split("|")
    : [...Object.values(library[suggested].labels), ...library[suggested].aliases.split("|")].map(normalize);
  const affinity = new Map<ThemeIllustrationId, number>();
  for (const word of new Set(terms)) {
    const ids = tags.get(word);
    if (!ids || ids.length > 24 || ambiguousTags.has(word)) continue;
    for (const id of ids) affinity.set(id, (affinity.get(id) ?? 0) + 1 / ids.length);
  }
  return [...affinity].filter(([, score]) => score >= 0.6).sort((first, second) => second[1] - first[1]).map(([id]) => id);
}
