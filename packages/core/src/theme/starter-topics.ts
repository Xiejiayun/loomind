import type { Locale } from "../i18n.js";

type Branch = [title: string, first: string, second: string];
export type StarterTopics = Record<Locale, Branch[]>;

export const organicTopics: Record<Locale, { title: string; branches: [Branch, Branch, Branch]; review: string }> = {
  zh: {
    title: "中心主题", review: "复盘与迭代",
    branches: [["核心思路", "关键洞察", "行动方案"], ["目标拆解", "短期里程碑", "长期愿景"], ["资源与风险", "核心资源", "潜在风险"]],
  },
  "zh-TW": {
    title: "中心主題", review: "回顧與改進",
    branches: [["核心構想", "關鍵洞察", "行動方案"], ["目標拆解", "短期里程碑", "長期願景"], ["資源與風險", "核心資源", "潛在風險"]],
  },
  en: {
    title: "Central Topic", review: "Review and refine",
    branches: [["Core idea", "Key insights", "Action plan"], ["Goals", "Near-term milestones", "Long-term vision"], ["Resources and risks", "Key resources", "Potential risks"]],
  },
  ja: {
    title: "中心トピック", review: "振り返りと改善",
    branches: [["基本方針", "主な気づき", "行動計画"], ["目標の整理", "短期の節目", "長期ビジョン"], ["リソースとリスク", "主なリソース", "潜在的なリスク"]],
  },
  ko: {
    title: "중심 주제", review: "회고와 개선",
    branches: [["핵심 아이디어", "주요 인사이트", "실행 계획"], ["목표 세분화", "단기 이정표", "장기 비전"], ["자원과 위험", "핵심 자원", "잠재적 위험"]],
  },
  es: {
    title: "Tema central", review: "Revisión y mejora",
    branches: [["Idea principal", "Hallazgos clave", "Plan de acción"], ["Objetivos", "Hitos a corto plazo", "Visión a largo plazo"], ["Recursos y riesgos", "Recursos clave", "Posibles riesgos"]],
  },
  fr: {
    title: "Sujet central", review: "Bilan et améliorations",
    branches: [["Idée principale", "Points clés", "Plan d’action"], ["Objectifs", "Jalons à court terme", "Vision à long terme"], ["Ressources et risques", "Ressources clés", "Risques potentiels"]],
  },
  de: {
    title: "Zentrales Thema", review: "Rückblick und Verbesserung",
    branches: [["Grundidee", "Wichtige Erkenntnisse", "Aktionsplan"], ["Ziele", "Kurzfristige Meilensteine", "Langfristige Vision"], ["Ressourcen und Risiken", "Wichtige Ressourcen", "Mögliche Risiken"]],
  },
  pt: {
    title: "Tema central", review: "Revisão e melhoria",
    branches: [["Ideia principal", "Descobertas importantes", "Plano de ação"], ["Objetivos", "Marcos de curto prazo", "Visão de longo prazo"], ["Recursos e riscos", "Recursos essenciais", "Possíveis riscos"]],
  },
  ru: {
    title: "Центральная тема", review: "Итоги и улучшения",
    branches: [["Основная идея", "Ключевые выводы", "План действий"], ["Цели", "Ближайшие этапы", "Долгосрочное видение"], ["Ресурсы и риски", "Ключевые ресурсы", "Возможные риски"]],
  },
};

export const trailNotes: StarterTopics = {
  zh: [
    ["林间小径", "从北门出发", "在木桥处左转"], ["湖边营地", "标出帐篷位置", "画下清晨的光线"],
    ["沿湖一圈", "找一片倒影", "听芦苇的声音"], ["植物速写", "描出叶缘", "记下花瓣颜色"],
    ["听声寻鸟", "录一段鸟鸣", "回来对照图鉴"], ["回家以后", "给照片标地点", "把路线寄给朋友"],
  ],
  "zh-TW": [
    ["林間小徑", "從北門出發", "在木橋處左轉"], ["湖邊營地", "標出帳篷位置", "畫下清晨的光線"],
    ["環湖一圈", "找一片倒影", "聽蘆葦的聲音"], ["植物速寫", "描出葉緣", "記下花瓣顏色"],
    ["聽聲尋鳥", "錄一段鳥鳴", "回來對照圖鑑"], ["回家以後", "為照片標上地點", "把路線寄給朋友"],
  ],
  en: [
    ["Forest trail", "Start at the north gate", "Turn left at the footbridge"], ["Lakeside camp", "Mark the tent site", "Sketch the morning light"],
    ["Lake loop", "Find a reflection", "Listen to the reeds"], ["Botanical sketches", "Trace a leaf edge", "Note the petal colors"],
    ["Birdsong", "Record a call", "Match it to a field guide"], ["Back home", "Label the photo locations", "Send a friend the route"],
  ],
  ja: [
    ["森の小道", "北門から出発", "木の橋を左折"], ["湖畔のキャンプ", "テントの位置を記す", "朝の光を描く"],
    ["湖を一周", "水面の景色を探す", "葦の音を聞く"], ["植物スケッチ", "葉の輪郭をなぞる", "花びらの色を記録"],
    ["鳥の声", "さえずりを録音", "図鑑で調べる"], ["帰宅後", "写真に場所を記す", "友人に道順を送る"],
  ],
  ko: [
    ["숲길", "북문에서 출발", "나무다리에서 좌회전"], ["호숫가 야영지", "텐트 위치 표시", "아침 햇살 그리기"],
    ["호수 한 바퀴", "물에 비친 풍경 찾기", "갈대 소리 듣기"], ["식물 스케치", "잎 가장자리 그리기", "꽃잎 색 적기"],
    ["새소리", "울음소리 녹음", "도감으로 확인"], ["집에 돌아와서", "사진에 장소 표시", "친구에게 길 알려 주기"],
  ],
  es: [
    ["Senda del bosque", "Salir por la puerta norte", "Girar a la izquierda en el puente"], ["Campamento", "Marcar la tienda", "Dibujar la luz del alba"],
    ["Vuelta al lago", "Buscar un reflejo", "Escuchar los juncos"], ["Bocetos de plantas", "Dibujar una hoja", "Anotar el color de los pétalos"],
    ["Canto de aves", "Grabar un canto", "Consultar la guía"], ["De vuelta", "Ubicar las fotos", "Compartir la ruta"],
  ],
  fr: [
    ["Sentier en forêt", "Partir de la porte nord", "Tourner à gauche au pont"], ["Bivouac", "Situer la tente", "Dessiner la lumière du matin"],
    ["Tour du lac", "Chercher un reflet", "Écouter les roseaux"], ["Croquis de plantes", "Tracer le bord d’une feuille", "Noter la couleur des pétales"],
    ["Chants d’oiseaux", "Enregistrer un chant", "Consulter le guide"], ["Au retour", "Situer les photos", "Partager l’itinéraire"],
  ],
  de: [
    ["Waldweg", "Am Nordtor starten", "Am Steg links abbiegen"], ["Zeltplatz", "Zelt einzeichnen", "Morgenlicht skizzieren"],
    ["Seerunde", "Spiegelung suchen", "Dem Schilf lauschen"], ["Pflanzenskizzen", "Blattrand zeichnen", "Blütenfarben notieren"],
    ["Vogelstimmen", "Einen Ruf aufnehmen", "Im Naturführer nachsehen"], ["Wieder daheim", "Fotos verorten", "Route teilen"],
  ],
  pt: [
    ["Trilha na mata", "Sair pelo portão norte", "Virar à esquerda na ponte"], ["Acampamento", "Marcar a barraca", "Desenhar a luz da manhã"],
    ["Volta ao lago", "Buscar um reflexo", "Ouvir os juncos"], ["Esboços de plantas", "Traçar o contorno da folha", "Anotar a cor das pétalas"],
    ["Canto das aves", "Gravar um canto", "Consultar o guia"], ["De volta", "Localizar as fotos", "Compartilhar a rota"],
  ],
  ru: [
    ["Лесная тропа", "Старт у северных ворот", "У мостика налево"], ["Стоянка", "Отметить палатку", "Зарисовать утренний свет"],
    ["Вокруг озера", "Найти отражение", "Послушать камыши"], ["Зарисовки растений", "Обвести край листа", "Записать цвет лепестков"],
    ["Пение птиц", "Записать голос", "Свериться с атласом"], ["Дома", "Подписать места на фото", "Поделиться маршрутом"],
  ],
};

export const nightSky: StarterTopics = {
  zh: [
    ["出发前", "查云量和月出时间", "带上星图和铅笔"], ["月亮速写", "描出亮面的轮廓", "标记观察时间"],
    ["移动的光点", "从哪边出现？", "有没有闪烁？"], ["等一颗流星", "划过哪两颗星？", "尾迹留了多久？"],
    ["目镜里的世界", "记下放大倍数", "画出最亮的三颗星"], ["连成星座", "找出熟悉的形状", "给新图案起个名字"],
  ],
  "zh-TW": [
    ["出發前", "查雲量和月出時間", "帶上星圖和鉛筆"], ["月亮速寫", "描出亮面的輪廓", "標記觀察時間"],
    ["移動的光點", "從哪邊出現？", "有沒有閃爍？"], ["等一顆流星", "劃過哪兩顆星？", "尾跡留了多久？"],
    ["目鏡裡的世界", "記下放大倍數", "畫出最亮的三顆星"], ["連成星座", "找出熟悉的形狀", "替新圖案取個名字"],
  ],
  en: [
    ["Before heading out", "Check clouds and moonrise", "Pack a star chart and pencil"], ["Moon sketch", "Trace the lit edge", "Note the time"],
    ["Moving lights", "Where did they appear?", "Did they blink?"], ["Meteor watch", "Which stars did it pass?", "How long did the trail last?"],
    ["Through the eyepiece", "Note the magnification", "Plot the three brightest stars"], ["Constellations", "Find a familiar shape", "Name a new pattern"],
  ],
  ja: [
    ["出発前", "雲量と月の出を確認", "星図と鉛筆を用意"], ["月のスケッチ", "明るい部分を描く", "観察時刻を記録"],
    ["動く光", "どこから来た？", "点滅していた？"], ["流れ星", "どの星を通った？", "光の跡は何秒？"],
    ["望遠鏡で", "倍率を書き留める", "明るい星を三つ描く"], ["星座", "見覚えのある形を探す", "新しい形に名前をつける"],
  ],
  ko: [
    ["출발 전", "구름과 월출 시각 확인", "별 지도와 연필 챙기기"], ["달 스케치", "밝은 부분 그리기", "관찰 시각 기록"],
    ["움직이는 빛", "어디에서 나타났나요?", "깜빡였나요?"], ["별똥별", "어떤 별을 지났나요?", "꼬리가 얼마나 오래 보였나요?"],
    ["망원경으로", "배율 적기", "가장 밝은 별 세 개 그리기"], ["별자리", "익숙한 모양 찾기", "새 모양에 이름 붙이기"],
  ],
  es: [
    ["Antes de salir", "Consultar nubes y salida lunar", "Llevar mapa y lápiz"], ["La Luna", "Dibujar el borde iluminado", "Anotar la hora"],
    ["Luces móviles", "¿Por dónde aparecieron?", "¿Parpadearon?"], ["Estrella fugaz", "¿Qué estrellas cruzó?", "¿Cuánto duró la estela?"],
    ["En el ocular", "Anotar los aumentos", "Marcar las tres más brillantes"], ["Constelaciones", "Buscar una forma familiar", "Nombrar una figura nueva"],
  ],
  fr: [
    ["Avant de partir", "Vérifier nuages et lever de Lune", "Prendre carte et crayon"], ["La Lune", "Tracer le bord éclairé", "Noter l’heure"],
    ["Lueurs mobiles", "D’où venaient-elles ?", "Clignotaient-elles ?"], ["Étoile filante", "Près de quelles étoiles ?", "Quelle durée pour la traînée ?"],
    ["À l’oculaire", "Noter le grossissement", "Placer les trois plus brillantes"], ["Constellations", "Repérer une forme connue", "Nommer une nouvelle figure"],
  ],
  de: [
    ["Vor dem Aufbruch", "Wolken und Mondaufgang prüfen", "Sternkarte und Stift einpacken"], ["Mondskizze", "Hellen Rand zeichnen", "Uhrzeit notieren"],
    ["Bewegte Lichter", "Wo tauchten sie auf?", "Blinkten sie?"], ["Sternschnuppe", "An welchen Sternen vorbei?", "Wie lange blieb die Spur?"],
    ["Im Okular", "Vergrößerung notieren", "Drei hellste Sterne eintragen"], ["Sternbilder", "Bekannte Form suchen", "Neuem Muster einen Namen geben"],
  ],
  pt: [
    ["Antes de sair", "Ver nuvens e nascer da Lua", "Levar mapa e lápis"], ["A Lua", "Traçar o lado iluminado", "Anotar a hora"],
    ["Luzes em movimento", "De onde surgiram?", "Piscaram?"], ["Estrela cadente", "Por quais estrelas passou?", "Quanto durou o rastro?"],
    ["Na ocular", "Registrar a ampliação", "Marcar as três mais brilhantes"], ["Constelações", "Buscar uma forma conhecida", "Nomear uma nova figura"],
  ],
  ru: [
    ["Перед выходом", "Проверить облачность и восход Луны", "Взять карту и карандаш"], ["Эскиз Луны", "Обвести освещённый край", "Отметить время"],
    ["Движущиеся огни", "Где появились?", "Мигали ли они?"], ["Метеор", "Мимо каких звёзд?", "Как долго был виден след?"],
    ["В окуляре", "Записать увеличение", "Нанести три яркие звезды"], ["Созвездия", "Найти знакомую фигуру", "Назвать новый узор"],
  ],
};

export const posterWorkshop: StarterTopics = {
  zh: [
    ["海报文案", "今晚，星空下看电影", "周六七点 · 旧车站广场"], ["画面草图", "用屋顶拼出银幕", "试印蓝红两色"],
    ["印前检查", "远看能读到时间吗？", "扫描报名二维码"], ["街头测试", "在书店橱窗贴一张", "问路人先看到了什么"],
  ],
  "zh-TW": [
    ["海報文案", "今晚，星空下看電影", "週六七點 · 舊車站廣場"], ["畫面草圖", "用屋頂拼出銀幕", "試印藍紅兩色"],
    ["印前檢查", "遠看能讀到時間嗎？", "掃描報名行動條碼"], ["街頭測試", "在書店櫥窗貼一張", "問路人先看到了什麼"],
  ],
  en: [
    ["The copy", "Cinema under the stars", "Sat 7 pm · Station Square"], ["First sketch", "Frame the screen with rooftops", "Test red and blue ink"],
    ["Print check", "Can you read the time from afar?", "Scan the RSVP code"], ["Street test", "Try the bookstore window", "Ask what catches the eye first"],
  ],
  ja: [
    ["コピー", "星空の下で映画を", "土曜19時・駅前広場"], ["下絵", "屋根でスクリーンを囲む", "赤と青で試し刷り"],
    ["印刷前", "遠くから時間が読める？", "予約コードを読み取る"], ["街で試す", "書店の窓に貼る", "最初に何が目に入ったか聞く"],
  ],
  ko: [
    ["문구", "별빛 아래 영화 한 편", "토요일 저녁 7시 · 역 광장"], ["첫 스케치", "지붕으로 스크린 감싸기", "빨강과 파랑으로 시험 인쇄"],
    ["인쇄 전", "멀리서도 시간이 보이나요?", "예약 코드 스캔"], ["거리 테스트", "서점 창문에 붙이기", "뭐가 먼저 보이는지 물어보기"],
  ],
  es: [
    ["Texto", "Cine bajo las estrellas", "Sáb. 19 h · Plaza de la Estación"], ["Boceto", "Enmarcar la pantalla con tejados", "Probar tinta roja y azul"],
    ["Prueba de impresión", "¿Se lee la hora de lejos?", "Escanear el código de reserva"], ["En la calle", "Probar en una librería", "Preguntar qué se ve primero"],
  ],
  fr: [
    ["Texte", "Cinéma sous les étoiles", "Samedi 19 h · Place de la Gare"], ["Croquis", "Encadrer l’écran de toits", "Tester les encres rouge et bleue"],
    ["Avant impression", "L’heure se lit-elle de loin ?", "Scanner le code de réservation"], ["Dans la rue", "Essayer la vitrine du libraire", "Qu’est-ce qui attire l’œil ?"],
  ],
  de: [
    ["Text", "Kino unter Sternen", "Sa. 19 Uhr · Bahnhofsplatz"], ["Entwurf", "Leinwand mit Dächern rahmen", "Rot und Blau testen"],
    ["Druckprobe", "Ist die Uhrzeit von Weitem lesbar?", "Anmeldecode scannen"], ["Auf der Straße", "Im Buchladen aufhängen", "Was fällt zuerst auf?"],
  ],
  pt: [
    ["Texto", "Cinema sob as estrelas", "Sáb. 19h · Praça da Estação"], ["Esboço", "Emoldurar a tela com telhados", "Testar tinta vermelha e azul"],
    ["Prova de impressão", "Dá para ler a hora de longe?", "Ler o código de inscrição"], ["Na rua", "Testar na vitrine da livraria", "Perguntar o que chama a atenção"],
  ],
  ru: [
    ["Текст", "Кино под звёздами", "Сб, 19:00 · Вокзальная площадь"], ["Эскиз", "Обрамить экран крышами", "Попробовать красный и синий"],
    ["Пробная печать", "Видно ли время издалека?", "Проверить код записи"], ["На улице", "Разместить в витрине книжного", "Что заметили первым?"],
  ],
};
