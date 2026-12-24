/**
 * Offline Multi-Font Scientific Glyph Templates & Topological Feature Extractor
 *
 * Zero-DOM, zero-CDN, pure TypeScript template bank covering:
 * - Geometric / grotesque sans (Arial / Helvetica / Origin / Nature)
 * - Bold sans (high-weight scientific publication labels)
 * - Humanist sans (Segoe UI / IBM Plex Sans / browser canvas at both high-res & 13px)
 * - Wide-aperture sans (Verdana / Matplotlib DejaVu Sans)
 * - Classic scientific serif (Times New Roman / PRB / LaTeX)
 * - Crisp 5x7 bitmap pixel font (software rasterizer / low-DPI plots)
 *
 * Each template is pre-compiled once at module load into zero-mean, unit-norm
 * 12x16 aspect-preserving and aspect-fitted Float32Arrays so runtime NCC matching
 * reduces to a single 192-float dot product (< 0.05 ms per glyph).
 */

export const GLYPH_W = 12;
export const GLYPH_H = 16;
export const GLYPH_LEN = GLYPH_W * GLYPH_H;

export const SUPPORTED_CHARS = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '-',
  '+',
  '.',
  '^',
  'e',
  'E',
] as const;

export type GlyphChar = (typeof SUPPORTED_CHARS)[number];

export interface GlyphTemplate {
  char: GlyphChar;
  font: string;
  aspectGrid: Float32Array;
  fitGrid: Float32Array;
  aspectRatio: number;
}

export interface GlyphTopology {
  holeCount: number;
  holeCentroidsY: number[];
  holeVerticalPos: 'none' | 'top' | 'middle' | 'bottom' | 'both';
  aspectRatio: number;
  fillRatio: number;
  hTransitionsTop: number;
  hTransitionsMid: number;
  hTransitionsBot: number;
  vTransitionsLeft: number;
  vTransitionsMid: number;
  vTransitionsRight: number;
  topMass: number;
  midMass: number;
  botMass: number;
  leftMass: number;
  rightMass: number;
}

export interface GlyphLineContext {
  lineTop: number;
  lineHeight: number;
  blobTop: number;
  blobBottom: number;
}

export interface CharMatchCandidate {
  char: GlyphChar;
  score: number;
  ncc: number;
  topoBonus: number;
  font: string;
}

/**
 * Canonical crisp 5x7 scientific pixel font bitmaps.
 * Used both to synthesize the `bitmap5x7` template family and for deterministic tests.
 */
export const BITMAP_5X7_FONT: Record<GlyphChar, readonly string[]> = {
  '0': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['01110', '10001', '00001', '00110', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['11111'],
  '+': ['00100', '00100', '11111', '00100', '00100'],
  '.': ['11', '11'],
  '^': ['00100', '01010', '10001'],
  e: ['01110', '10001', '11111', '10000', '01110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
};

/** Compact 10x14 inner grayscale templates (0..9) + true aspect ratio (bw/bh) */
const RAW_FONT_DATA: Record<string, Record<GlyphChar, { g: string; r: number }>> = {
  arial: {
    '0': { g: '00379973000387447830178100177138500004934930000395592000029669200002966920000296592000029649300003943850000493178200177103884478300037997300', r: 0.7 },
    '1': { g: '00000026870000047997012479999736897468975542104797000000479700000047970000004797000000479700000047970000004797000000479700000047970000004797', r: 0.4 },
    '2': { g: '01479984100597446951286100058349300003941210000394000000178200000059510000169610000169610000278410000278400000178310000059855555537999999996', r: 0.7 },
    '3': { g: '00379963000487447830277100286138400007721110002861000135872000028997200000003882000000049512000002864930000296386100168315874478510147997310', r: 0.7 },
    '4': { g: '00000078000000049800000028980000007778000004827800002840780000670078000482007800284000780059888899852555558853000000780000000078000000007800', r: 0.75 },
    '5': { g: '01899999820387555551048300000005810000001774776200289766795128610027830000000396000000018712100001875940000395387100168205974478400137997300', r: 0.7 },
    '6': { g: '00268985100278546951168200058328500002424920111000583589851069773369617971000594694000029659300001863940000295178200168303885468510026998410', r: 0.7 },
    '7': { g: '59999999973555555895000000386100000178200000059400000018710000005840000002871000000494000000169100000018700000002950000000494000000049300000', r: 0.7 },
    '8': { g: '00379973000387447840178100177228600006821781001772037744773001699997101783003872494000039559200001875920000286386100059415974469510147998410', r: 0.7 },
    '9': { g: '01379963000597447830387100167259300003945820000295593000039739500006971596336897015898538600011102842420000483285000286115864587200148986200', r: 0.7 },
    '-': { g: '78999999877899999987789999998778999999877899999987789999998778999999877899999987789999998778999999877899999987789999998778999999877899999987', r: 4 },
    '+': { g: '00017710000001771000000177100000017710000001771000466688666479999999975666886665122277222100017710000001771000000177100000017710000001771000', r: 1.077 },
    '.': { g: '44799996334479999633447999963344799996334479999633447999963344799996334479999633447999963344799996334479999633447999963344799996334479999633', r: 1.333 },
    '^': { g: '00018820000003893000000599500000169971000028768300004944950001583286100278217720038611693004940049511683002871287200168249610015945940000487', r: 1.091 },
    'e': { g: '00169972000289888830168510387138600004934930000295695444448669999999977954444443692000000059300000003861000264169510278302898889610026998410', r: 0.933 },
    'E': { g: '49999999824965555551482000000048200000004820000000485444442049999999604842222210482000000048200000004820000000482000000049655555524999999994', r: 0.85 },
  },
  arialBold: {
    '0': { g: '00379973000389999830179988997138961159934983003894598200289669820028966982002896598200289649830038943996115983179988997103899998300037997300', r: 0.7 },
    '1': { g: '00000289940000279994012589999426899999944998659994486204999412000499940000049994000004999400000499940000049994000004999400000499940000049994', r: 0.5 },
    '2': { g: '00379985100499999961289977899449951049964772002895000000388300000279610000289710000379620000388410000388400000279987777559999999977999999997', r: 0.7 },
    '3': { g: '00379973000389999830179878996127840179820121016971000036983000017995000001578961000000499437720028954995114995289987898304899999510037997310', r: 0.7 },
    '4': { g: '00000498100000189810000059981000028998100006989810003975981001783498100595049810288204981049988999854999999995122225983100000498100000049810', r: 0.8 },
    '5': { g: '01899999930289999993039987777205971000001696111000179889852028999999712897668995133100289712200017975994103897389877899415999999510137997410', r: 0.7 },
    '6': { g: '00258984100279999951169987898328972048844994111221599579962069999999716999768995599610289749940017973897202897169987899402799999610026998410', r: 0.7 },
    '7': { g: '69999999976999999997477777898300000279500000069710000039820000017961000004883000001697100000289500000039930000005991000000798100000079700000', r: 0.7 },
    '8': { g: '01489984101599999951289622698239830038943894003883159844895101699996101698778961399400499459820028955982002895499622699415999999510147998410', r: 0.7 },
    '9': { g: '01489962001599999830499878997169830169837981004994798301699659986799961699999996025997589511211149943884016983289878996115999997200148985200', r: 0.7 },
    '-': { g: '28999999832899999983289999998328999999832899999983289999998328999999832899999983289999998328999999832899999983289999998328999999832899999983', r: 2.25 },
    '+': { g: '00008940000000894000000089400000008940000000894000399999999839999999983999999998399999999800008940000000894000000089400000008940000000894000', r: 1.071 },
    '.': { g: '11889999771188999977118899997711889999771188999977118899997711889999771188999977118899997711889999771188999977118899997711889999771188999977', r: 1.25 },
    '^': { g: '00038820000005994000001699500000189971000039998200005989940001796796000289469710039834982005971289401796117961289401697149830059826982003994', r: 1.273 },
    'e': { g: '00279972000289999830179977897139951159935982001895798444489779999999977999999997798444444359820000003995103530179977898403899999710027998510', r: 0.933 },
    'E': { g: '59999999935999999993599777777259700000005970000000598444443059999999705999999970598444443059700000005970000000599777777459999999955999999995', r: 0.85 },
  },
  segoe: {
    '0': { g: '00269973000177447830158200177128500004833830000294482000018548200001855920000185482000018539300002842850000482167100176102874477200027996200', r: 0.7 },
    '1': { g: '00001246741245689984378762688413210058840000005884000000588400000058840000005884000000588400000058840000005884000000588400000058840000005884', r: 0.4 },
    '2': { g: '01589962000574448720021000285000000017610000001761000000284000000167100000277200000376200000484000000483000000175000000038644444313999999993', r: 0.7 },
    '3': { g: '14799963002644458830000000387100000017710000002761000002673002667752000266678620000001377200000004840000000485100000168365444478404799985200', r: 0.6 },
    '4': { g: '00000069100000029910000016891000004748100001743810001661381000482038100383003810275100381059988889862555556953000000381000000038100000003810', r: 0.75 },
    '5': { g: '04999999810585444431167200000016720000001771000000177443210017999986200000015882000000048500000002760000000386000000168336444578512799986310', r: 0.6 },
    '6': { g: '00025998400028744440017610000004820000001660000000284134310038579997303984102782396000039428400001851750000284057200048301774458500026998410', r: 0.7 },
    '7': { g: '49999999942444444783000000175000000048200000027500000005820000001861000000383000000167100000028500000004920000001681000000186000000028500000', r: 0.7 },
    '8': { g: '00269973000287446840168100177116700005720582001761016744772000599996101583002761285000048349300002854930000295286100058304874469510037998410', r: 0.7 },
    '9': { g: '00379973000486447820276100176138300004824820000383384000049417830038940269997483001343138300000004720000001761000001583004544684000489963000', r: 0.7 },
    '-': { g: '48999999714899999971489999997148999999714899999971489999997148999999714788888861478888886147888888614788888861478888886147888888614788888861', r: 4.5 },
    '+': { g: '00005600000000560000000056000000005600000000560000000056000059999999964888998885000056000000005600000000560000000056000000005600000000450000', r: 1 },
    '.': { g: '11477885221147788522114778852211477885222258899633446999975544699997554469999755446999975522588996331147788522114778852211477885221147788522', r: 1.333 },
    '^': { g: '00006400000001861000000398200000049940000017786000002945810000482383000067117600018500681003930039300581001760176000058128400003934920000185', r: 1.273 },
    'e': { g: '00169972000289999820169400396139500006825830000483771000038479999999947999999994771000000067200000004940000000179300024103899999610027998510', r: 0.929 },
    'E': { g: '59999999615964444420584000000058400000005840000000584000000059766666205976666620584000000058400000005840000000584000000059644444315999999982', r: 0.6 },
  },
  segoe13: {
    '0': { g: '00259973000135556410025500553004420025500442002551054100156116410014511641001451054100156105520025510552002550025500552001465553100037995200', r: 0.889 },
    '1': { g: '00004499220044558822118855882200111188220000118822000011882200001188220000118822000011882200001188220000118822000011882200001188220000118822', r: 0.556 },
    '2': { g: '13899974102355556631432101384300000026540000002643000000263200000556200001255410001683200012543110001363100000653100000066655555447899999987', r: 0.667 },
    '3': { g: '13899974101355566621222102484200000136320000013631000002362002567642100256765211000002495300000126440000002544430001384344555555214699997310', r: 0.667 },
    '4': { g: '00000475100000068510000018851000015574100002647410001462641001452264100255126410054102641027876788513788899962000002641000000264100000026410', r: 0.889 },
    '5': { g: '13899999531376555532137310000023620000002475332100249999741001222347420000013753000000135600000014560000002555432101384345655555214699997310', r: 0.667 },
    '6': { g: '00178995200235555310046310000024400000004443333100655999821076622355307650014640742001275164200127515430012641367102663014655563100259986100', r: 0.778 },
    '7': { g: '78999998514455568640000002642000001362000000245100000045300000015510000002551000001443000000163200000016310000012620000002462000000246200000', r: 0.778 },
    '8': { g: '00379973000146556410025500552003430034300344004430025500552000247742000124774210046400464015520025511652002561045300355002455554200047997400', r: 0.889 },
    '9': { g: '02689986202366556631457300374365210013556521001256652100125665520025675563223567037899856601233334550000002544000002473123555554203599986100', r: 0.667 },
    '-': { g: '44799998774479999877447999987744799998774479999877447999987744799998774479999877447999987744799998774479999877447999987744799998774479999877', r: 4 },
    '+': { g: '00014310000001431000000143100000014310000001431000000143100016899998611689999861000143100000014310000001431000000143100000014310000001431000', r: 1.143 },
    '.': { g: '99999777779999977777999997777799999777779999977777999997777799999777779999977777999997777799999777779999977777999997777799999777779999977777', r: 1 },
    '^': { g: '00057320000005732000000574300001279851000127985100014567521002642555200264255520247312463135720137313572013731763100146786210013788621001378', r: 1.2 },
    'e': { g: '01479986200147998620347300265434730026547531001356753100135678999999877899999987652100000065210000004573000000457300000002689999530268999953', r: 0.857 },
    'E': { g: '13899999761376555543137310000013731000001373100000137310000013877777421387777742137310000013731000001373100000137310000013765555441389999987', r: 0.667 },
  },
  verdana: {
    '0': { g: '00379983000387557840168200177238500004944930000295493000028659300002875930000287493000028649300002953850000494168200177203875578400037998300', r: 0.737 },
    '1': { g: '00016830000014883000578998300046678830000002783000000278300000027830000002783000000278300000027830000002783000000278300034458864436999999996', r: 0.579 },
    '2': { g: '03689973002885457840142000287100000006820000000782000000287100000168400000048610000049610000048610000048610000158510000039854444434999999997', r: 0.737 },
    '3': { g: '02589984101785456961142000168300000004930000000682000012584000028984100001346851000000059300000003950000000395241000178338754579511369997310', r: 0.737 },
    '4': { g: '00000386000000179600000058860000038376000017517600016711760004820176002740017600472112762149999999941333338731000001760000000176000000017600', r: 0.842 },
    '5': { g: '38999999943874444442386000000038600000003860000000388887620025666688510000013883000000049500000003950000000494521000288278654588402589986200', r: 0.684 },
    '6': { g: '00026998100048754610038610010017710000002840000000493578630059866689305931002771591000048349200004933930000482177200276103874478200037996200', r: 0.789 },
    '7': { g: '49999999972444444587000000028500000006820000002850000001682000000385000000078200000039500000017720000004840000001781000000494000000177200000', r: 0.737 },
    '8': { g: '01379984101597546961286100159339500003942871000483158741276101688997101573348851484000159568200002876920000187496100149516975468610148998410', r: 0.737 },
    '9': { g: '01479973001586457840385100277268200004947810000295682000028649610013971697666896014787549500000004830000001771010001683004545784000499862000', r: 0.737 },
    '-': { g: '17999999971799999997179999999717999999971799999997179999999717999999971799999997179999999717999999971799999997179999999717999999971799999997', r: 4.5 },
    '+': { g: '00006500000000650000000065000000006500000000650000000065000048889988844888998884000065000000006500000000650000000065000000006500000000650000', r: 1.125 },
    '.': { g: '44799997664479999766447999976644799997664479999766447999976644799997664479999766447999976644799997664479999766447999976644799997664479999766', r: 1 },
    '^': { g: '00006600000001881000000299200000049940000017557100002833820000391193000076006700018400481003820028300670000760185000058128300003824810000184', r: 1.8 },
    'e': { g: '00158984000169888940048510278217710003843840000185495444448649999999964964444443493000000038500000001771000012059620037401698888940014899730', r: 0.933 },
    'E': { g: '69999999976864444443682000000068200000006820000000683111111169999999976853333333682000000068200000006820000000682000000068644444436999999997', r: 0.684 },
  },
  times: {
    '0': { g: '00156651000165115610058200185017700006723960000593495000049459400004955940000495494000049439500005932760000772058100185001651156100015665100', r: 0.7 },
    '1': { g: '01235841002247994100001499410000138941000003894100000389410000038941000003894100000389410000038941000003894100001389410000149952004678998765', r: 0.4 },
    '2': { g: '00489851000475589610251002794022000048500000002840000000382000000056000000036100000005300000014300000014300000004300002215644445616999999960', r: 0.7 },
    '3': { g: '00379972000364469720131001694000000048300000005610000025710000058986100000147961000000288200000005820000000472000000055126420145102798653100', r: 0.65 },
    '4': { g: '00000058000000029800000015880000004378000002517800001510780000430078000250007800151000780038888899852455558853000000780000000078000000007800', r: 0.75 },
    '5': { g: '00159999930037777751015311110004742000001799873000145679951000001589500000003882000000158300000003830000000461110000253088532453004898742000', r: 0.6 },
    '6': { g: '00000356620001574100001671000001672000000384111000178446851028721148614950000793495000049439500003942870000393168200057101761027300026765200', r: 0.7 },
    '7': { g: '04999999931675555772241000056111000017300000002710000000550000000163000000037100000005500000001730000000271000000055000000027200000003700000', r: 0.7 },
    '8': { g: '01466664101662002661483000048349400004832884102651038963541000379851000135689620156203796148300026956820000287583000027516720015620157666420', r: 0.6 },
    '9': { g: '00256752000372016710175000286139300007824930000593494000059439710005941695113882015875587100011148400000027610000017610000137510002675300000', r: 0.7 },
    '-': { g: '78999999877899999987789999998778999999877899999987789999998778999999877899999987789999998733444444331111111111111111111111111111111111111111', r: 2.667 },
    '+': { g: '00002400000000240000000024000000002400000000240000000024000048889988870111251111000024000000002400000000240000000024000000002400000000130000', r: 1.063 },
    '.': { g: '22699996442269999644226999964422699996443369999744447999976644799997664479999766447999976622588996442258899522225889952222588995222258899522', r: 1.333 },
    '^': { g: '00004500000000781000000289200000038840000006557000001822820000371174000066005600018300281003810008400650000571183000038238100001735700000065', r: 1.273 },
    'e': { g: '00148984000165127940056100288227400016953720001696599999999757200000005830000000594000000339710000242895100152059984476101799998200015997200', r: 0.857 },
    'E': { g: '48976667700394000150028400002002840000000284000200028400141002876677100284001510028400031002840000000284000001028400001303940001524898666771', r: 0.9 },
  },
};

/**
 * Exact box-area-averaged resampling of a grayscale ink patch (bw x bh, values in [0..1])
 * into a 12x16 grid with a guaranteed 1px white border (10x14 active inner area).
 * - 'aspect': preserves aspect ratio, centered inside 10x14
 * - 'fit': fills the 10x14 inner box tightly (invariant to font condensation/width)
 */
export function normalizeGlyphPatch(
  ink: Float32Array,
  bw: number,
  bh: number,
  mode: 'aspect' | 'fit',
): Float32Array {
  const out = new Float32Array(GLYPH_LEN);
  if (bw <= 0 || bh <= 0) return out;

  const innerW = GLYPH_W - 2; // 10
  const innerH = GLYPH_H - 2; // 14

  let scaleX: number;
  let scaleY: number;
  if (mode === 'aspect') {
    const s = Math.min(innerW / bw, innerH / bh);
    scaleX = s;
    scaleY = s;
  } else {
    scaleX = innerW / bw;
    scaleY = innerH / bh;
  }

  const scaledW = bw * scaleX;
  const scaledH = bh * scaleY;
  const offX = (GLYPH_W - scaledW) * 0.5;
  const offY = (GLYPH_H - scaledH) * 0.5;

  let maxV = 0;
  for (let dy = 0; dy < GLYPH_H; dy++) {
    const sy0 = (dy - offY) / scaleY;
    const sy1 = (dy + 1 - offY) / scaleY;
    if (sy1 <= 0 || sy0 >= bh) continue;

    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(bh - 1, Math.floor(sy1 - 1e-6));
    const rowOff = dy * GLYPH_W;

    for (let dx = 0; dx < GLYPH_W; dx++) {
      const sx0 = (dx - offX) / scaleX;
      const sx1 = (dx + 1 - offX) / scaleX;
      if (sx1 <= 0 || sx0 >= bw) continue;

      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(bw - 1, Math.floor(sx1 - 1e-6));

      let sum = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const oy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (oy <= 0) continue;
        const srcRow = sy * bw;
        for (let sx = ix0; sx <= ix1; sx++) {
          const ox = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (ox <= 0) continue;
          sum += ink[srcRow + sx]! * ox * oy;
        }
      }

      const totalBox = (sx1 - sx0) * (sy1 - sy0);
      const val = totalBox > 0 ? sum / totalBox : 0;
      out[rowOff + dx] = val;
      if (val > maxV) maxV = val;
    }
  }

  if (maxV > 1e-6) {
    const inv = 1 / maxV;
    for (let i = 0; i < GLYPH_LEN; i++) {
      out[i] = out[i]! * inv;
    }
  }
  return out;
}

/**
 * Convert a 12x16 intensity grid into a zero-mean, unit-L2-norm vector
 * so NCC between any two grids is a single dot product in [-1, 1].
 */
export function toZeroMeanUnitNorm(grid: Float32Array): Float32Array {
  const n = grid.length;
  const out = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += grid[i]!;
  const mean = sum / n;

  let normSq = 0;
  for (let i = 0; i < n; i++) {
    const d = grid[i]! - mean;
    out[i] = d;
    normSq += d * d;
  }

  if (normSq > 1e-10) {
    const invNorm = 1 / Math.sqrt(normSq);
    for (let i = 0; i < n; i++) {
      out[i] = out[i]! * invNorm;
    }
  }
  return out;
}

function dot192(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < GLYPH_LEN; i++) {
    s += a[i]! * b[i]!;
  }
  return s;
}

function buildTemplatesFromRaw(): GlyphTemplate[] {
  const compiled: GlyphTemplate[] = [];

  for (const [font, charMap] of Object.entries(RAW_FONT_DATA)) {
    for (const ch of SUPPORTED_CHARS) {
      const entry = charMap[ch];
      const inner10x14 = new Float32Array(140);
      for (let i = 0; i < 140; i++) {
        inner10x14[i] = (entry.g.charCodeAt(i) - 48) / 9;
      }

      // Fit 12x16 directly embeds the 10x14 inner grid with 1px white border
      const fitRaw = new Float32Array(GLYPH_LEN);
      for (let y = 0; y < 14; y++) {
        const dst = (y + 1) * GLYPH_W + 1;
        const src = y * 10;
        for (let x = 0; x < 10; x++) {
          fitRaw[dst + x] = inner10x14[src + x]!;
        }
      }

      // Reconstruct aspect-preserving 12x16 grid from inner10x14 + true aspect ratio
      const refH = 14;
      const refW = Math.max(1, Math.round(refH * entry.r));
      const aspectRaw = normalizeGlyphPatch(
        resampleToSize(inner10x14, 10, 14, refW, refH),
        refW,
        refH,
        'aspect',
      );

      compiled.push({
        char: ch,
        font,
        aspectGrid: toZeroMeanUnitNorm(aspectRaw),
        fitGrid: toZeroMeanUnitNorm(fitRaw),
        aspectRatio: entry.r,
      });
    }
  }

  // Synthesize crisp 5x7 bitmap font templates (plus narrow footless '1' variant)
  for (const ch of SUPPORTED_CHARS) {
    const rows = BITMAP_5X7_FONT[ch];
    const bh = rows.length;
    const bw = rows[0]!.length;
    const patch = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      const row = rows[y]!;
      for (let x = 0; x < bw; x++) {
        patch[y * bw + x] = row[x] === '1' ? 1 : 0;
      }
    }
    compiled.push({
      char: ch,
      font: 'bitmap5x7',
      aspectGrid: toZeroMeanUnitNorm(normalizeGlyphPatch(patch, bw, bh, 'aspect')),
      fitGrid: toZeroMeanUnitNorm(normalizeGlyphPatch(patch, bw, bh, 'fit')),
      aspectRatio: bw / bh,
    });
  }

  // Extra narrow sans/bitmap '1' variant (no bottom serif bar, e.g. vertical bar + small top serif)
  {
    const narrow1 = ['010', '110', '010', '010', '010', '010', '010'];
    const bh = narrow1.length;
    const bw = 3;
    const patch = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        patch[y * bw + x] = narrow1[y]![x] === '1' ? 1 : 0;
      }
    }
    compiled.push({
      char: '1',
      font: 'bitmapNarrow1',
      aspectGrid: toZeroMeanUnitNorm(normalizeGlyphPatch(patch, bw, bh, 'aspect')),
      fitGrid: toZeroMeanUnitNorm(normalizeGlyphPatch(patch, bw, bh, 'fit')),
      aspectRatio: bw / bh,
    });
  }

  // Extra bare vertical-bar '1' variant (pure geometric I-bar, e.g. thin Helvetica/bitmap 1)
  {
    const bar1 = ['1', '1', '1', '1', '1', '1', '1'];
    const bh = bar1.length;
    const bw = 1;
    const patch = new Float32Array(bw * bh);
    patch.fill(1);
    compiled.push({
      char: '1',
      font: 'bitmapBar1',
      aspectGrid: toZeroMeanUnitNorm(normalizeGlyphPatch(patch, bw, bh, 'aspect')),
      fitGrid: toZeroMeanUnitNorm(normalizeGlyphPatch(patch, bw, bh, 'fit')),
      aspectRatio: 0.2,
    });
  }

  return compiled;
}

function resampleToSize(
  src: Float32Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Float32Array {
  const out = new Float32Array(dw * dh);
  const sxScale = sw / dw;
  const syScale = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy0 = y * syScale;
    const sy1 = (y + 1) * syScale;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(sh - 1, Math.floor(sy1 - 1e-6));
    for (let x = 0; x < dw; x++) {
      const sx0 = x * sxScale;
      const sx1 = (x + 1) * sxScale;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(sw - 1, Math.floor(sx1 - 1e-6));
      let sum = 0;
      let area = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const oy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = ix0; sx <= ix1; sx++) {
          const ox = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = ox * oy;
          sum += src[sy * sw + sx]! * w;
          area += w;
        }
      }
      out[y * dw + x] = area > 0 ? sum / area : 0;
    }
  }
  return out;
}

/** Pre-compiled multi-font template bank (lazy-initialized once, pure zero-DOM TS) */
let cachedTemplates: GlyphTemplate[] | null = null;

export function getGlyphTemplates(): readonly GlyphTemplate[] {
  if (!cachedTemplates) {
    cachedTemplates = buildTemplatesFromRaw();
  }
  return cachedTemplates;
}

/** Find enclosed Euler holes on a 12x16 normalized grid at a given binary threshold */
function detectEnclosedHoles(
  fitGrid: Float32Array,
  threshold: number,
): Array<{ area: number; cy: number; meanVal: number }> {
  const visited = new Uint8Array(GLYPH_LEN);
  const queue = new Int32Array(GLYPH_LEN);

  // Mark foreground pixels as non-traversable (2)
  for (let i = 0; i < GLYPH_LEN; i++) {
    if (fitGrid[i]! >= threshold) {
      visited[i] = 2;
    }
  }

  // BFS flood-fill exterior background starting from guaranteed-zero (0, 0) border
  let head = 0;
  let tail = 0;
  if (visited[0] === 0) {
    visited[0] = 1;
    queue[tail++] = 0;
  }
  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % GLYPH_W;
    const y = (idx - x) / GLYPH_W;

    if (x > 0 && visited[idx - 1] === 0) {
      visited[idx - 1] = 1;
      queue[tail++] = idx - 1;
    }
    if (x + 1 < GLYPH_W && visited[idx + 1] === 0) {
      visited[idx + 1] = 1;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && visited[idx - GLYPH_W] === 0) {
      visited[idx - GLYPH_W] = 1;
      queue[tail++] = idx - GLYPH_W;
    }
    if (y + 1 < GLYPH_H && visited[idx + GLYPH_W] === 0) {
      visited[idx + GLYPH_W] = 1;
      queue[tail++] = idx + GLYPH_W;
    }
  }

  // Collect remaining unvisited (visited === 0) components -> enclosed holes
  const holes: Array<{ area: number; cy: number; meanVal: number }> = [];
  for (let i = 0; i < GLYPH_LEN; i++) {
    if (visited[i] !== 0) continue;
    let hHead = 0;
    let hTail = 0;
    visited[i] = 3;
    queue[hTail++] = i;
    let area = 0;
    let sumY = 0;
    let sumVal = 0;

    while (hHead < hTail) {
      const idx = queue[hHead++]!;
      const x = idx % GLYPH_W;
      const y = (idx - x) / GLYPH_W;
      area++;
      sumY += y;
      sumVal += fitGrid[idx]!;

      if (x > 0 && visited[idx - 1] === 0) {
        visited[idx - 1] = 3;
        queue[hTail++] = idx - 1;
      }
      if (x + 1 < GLYPH_W && visited[idx + 1] === 0) {
        visited[idx + 1] = 3;
        queue[hTail++] = idx + 1;
      }
      if (y > 0 && visited[idx - GLYPH_W] === 0) {
        visited[idx - GLYPH_W] = 3;
        queue[hTail++] = idx - GLYPH_W;
      }
      if (y + 1 < GLYPH_H && visited[idx + GLYPH_W] === 0) {
        visited[idx + GLYPH_W] = 3;
        queue[hTail++] = idx + GLYPH_W;
      }
    }

    const meanVal = sumVal / area;
    if (area >= 2 && meanVal < threshold * 0.9) {
      // Normalize cy into [0, 1] across inner rows [1..14]
      const cy = Math.max(0, Math.min(1, (sumY / area - 1) / 13));
      holes.push({ area, cy, meanVal });
    }
  }

  holes.sort((a, b) => a.cy - b.cy);
  return holes;
}

function countHorizontalTransitions(fitGrid: Float32Array, row: number, thresh: number): number {
  let prev = 0;
  let count = 0;
  const off = row * GLYPH_W;
  for (let x = 0; x < GLYPH_W; x++) {
    const cur = fitGrid[off + x]! >= thresh ? 1 : 0;
    if (cur === 1 && prev === 0) count++;
    prev = cur;
  }
  return count;
}

function countVerticalTransitions(fitGrid: Float32Array, col: number, thresh: number): number {
  let prev = 0;
  let count = 0;
  for (let y = 0; y < GLYPH_H; y++) {
    const cur = fitGrid[y * GLYPH_W + col]! >= thresh ? 1 : 0;
    if (cur === 1 && prev === 0) count++;
    prev = cur;
  }
  return count;
}

/**
 * Extract topological & geometric features (Euler holes, hole vertical centroid,
 * aspect ratio, ink density, H/V stroke transitions, and regional ink balance).
 */
export function extractGlyphTopology(
  ink: Float32Array,
  bw: number,
  bh: number,
  precomputedFitGrid?: Float32Array,
): GlyphTopology {
  const fitGrid = precomputedFitGrid ?? normalizeGlyphPatch(ink, bw, bh, 'fit');
  const aspectRatio = bh > 0 ? bw / bh : 1;

  let fillSum = 0;
  for (let i = 0; i < ink.length; i++) fillSum += ink[i]!;
  const fillRatio = ink.length > 0 ? fillSum / ink.length : 0;

  let holes = detectEnclosedHoles(fitGrid, 0.42);
  // Small anti-aliased glyphs (<= 11px tall) can partially fill tight cavities (e.g. '8', '6', '9')
  if (holes.length <= 1 && bh <= 11) {
    const altHoles = detectEnclosedHoles(fitGrid, 0.56);
    if (altHoles.length > holes.length && altHoles.length <= 2) {
      holes = altHoles;
    }
  }

  const holeCentroidsY = holes.map((h) => h.cy);
  let holeVerticalPos: GlyphTopology['holeVerticalPos'] = 'none';
  if (holes.length >= 2) {
    holeVerticalPos = 'both';
  } else if (holes.length === 1) {
    const cy = holes[0]!.cy;
    if (cy < 0.43) holeVerticalPos = 'top';
    else if (cy > 0.57) holeVerticalPos = 'bottom';
    else holeVerticalPos = 'middle';
  }

  let topSum = 0;
  let midSum = 0;
  let botSum = 0;
  let leftSum = 0;
  let rightSum = 0;
  let totalSum = 0;

  for (let y = 1; y <= 14; y++) {
    const rowOff = y * GLYPH_W;
    for (let x = 1; x <= 10; x++) {
      const v = fitGrid[rowOff + x]!;
      totalSum += v;
      if (y <= 5) topSum += v;
      else if (y <= 10) midSum += v;
      else botSum += v;
      if (x <= 5) leftSum += v;
      else rightSum += v;
    }
  }
  const denom = Math.max(1e-6, totalSum);

  return {
    holeCount: holes.length,
    holeCentroidsY,
    holeVerticalPos,
    aspectRatio,
    fillRatio,
    hTransitionsTop: countHorizontalTransitions(fitGrid, 4, 0.42),
    hTransitionsMid: countHorizontalTransitions(fitGrid, 8, 0.42),
    hTransitionsBot: countHorizontalTransitions(fitGrid, 12, 0.42),
    vTransitionsLeft: countVerticalTransitions(fitGrid, 3, 0.42),
    vTransitionsMid: countVerticalTransitions(fitGrid, 6, 0.42),
    vTransitionsRight: countVerticalTransitions(fitGrid, 8, 0.42),
    topMass: topSum / denom,
    midMass: midSum / denom,
    botMass: botSum / denom,
    leftMass: leftSum / denom,
    rightMass: rightSum / denom,
  };
}

/**
 * Classify a single extracted character blob using hybrid multi-font NCC template
 * matching + topological features + line-relative geometry.
 * Returns deduplicated per-character candidates sorted best-first.
 */
export function classifyGlyphPatch(
  ink: Float32Array,
  bw: number,
  bh: number,
  lineContext?: GlyphLineContext,
): CharMatchCandidate[] {
  const aspectRaw = normalizeGlyphPatch(ink, bw, bh, 'aspect');
  const fitRaw = normalizeGlyphPatch(ink, bw, bh, 'fit');
  const aspectVec = toZeroMeanUnitNorm(aspectRaw);
  const fitVec = toZeroMeanUnitNorm(fitRaw);
  const topo = extractGlyphTopology(ink, bw, bh, fitRaw);

  const templates = getGlyphTemplates();

  // Compute best NCC per character across all font families
  const bestPerChar = new Map<GlyphChar, { ncc: number; font: string }>();

  for (let i = 0; i < templates.length; i++) {
    const tpl = templates[i]!;
    const nccA = dot192(aspectVec, tpl.aspectGrid);
    const nccF = dot192(fitVec, tpl.fitGrid);
    const isSymbol =
      tpl.char === '-' || tpl.char === '.' || tpl.char === '+' || tpl.char === '^';
    const combinedNcc = isSymbol ? 0.72 * nccA + 0.28 * nccF : 0.54 * nccA + 0.46 * nccF;

    const prev = bestPerChar.get(tpl.char);
    if (!prev || combinedNcc > prev.ncc) {
      bestPerChar.set(tpl.char, { ncc: combinedNcc, font: tpl.font });
    }
  }

  // Optional line-relative geometry metrics
  const hasLine = lineContext !== undefined && lineContext.lineHeight > 0;
  const relH = hasLine ? bh / lineContext.lineHeight : 1;
  const relTop = hasLine
    ? (lineContext.blobTop - lineContext.lineTop) / lineContext.lineHeight
    : 0;
  const relBot = hasLine
    ? (lineContext.blobBottom - lineContext.lineTop) / lineContext.lineHeight
    : 1;
  const relCy = 0.5 * (relTop + relBot);

  const isLikelyDot =
    topo.holeCount === 0 &&
    topo.aspectRatio >= 0.42 &&
    topo.aspectRatio <= 2.2 &&
    topo.fillRatio >= 0.4 &&
    ((hasLine && relH <= 0.38 && bw <= Math.max(5, 0.46 * lineContext.lineHeight) && relBot >= 0.62) ||
      (!hasLine && bw <= 4 && bh <= 4));

  const isLikelyMinus =
    topo.holeCount === 0 &&
    topo.aspectRatio >= 1.55 &&
    topo.fillRatio >= 0.48 &&
    (!hasLine || (relH <= 0.4 && relCy <= 0.85));

  const isLikelyTopCaret =
    hasLine &&
    topo.holeCount === 0 &&
    relTop <= 0.28 &&
    relBot <= 0.68 &&
    relH >= 0.28 &&
    relH <= 0.72 &&
    topo.aspectRatio >= 0.65 &&
    topo.aspectRatio <= 2.2 &&
    !isLikelyMinus &&
    !isLikelyDot;

  const candidates: CharMatchCandidate[] = [];

  for (const [ch, { ncc, font }] of bestPerChar.entries()) {
    let bonus = 0;

    // Strong geometric priors for punctuation & signs
    if (ch === '.') {
      if (isLikelyDot) {
        bonus += 0.34;
      } else if (hasLine && (relH > 0.46 || relBot < 0.55)) {
        bonus -= 0.55;
      } else if (topo.aspectRatio > 2.3 || topo.aspectRatio < 0.4) {
        bonus -= 0.35;
      }
    } else if (ch === '-') {
      if (isLikelyMinus) {
        bonus += 0.34;
      } else if (topo.aspectRatio < 1.35 || (hasLine && relH > 0.45)) {
        bonus -= 0.55;
      }
    } else if (ch === '^') {
      if (topo.holeCount > 0) {
        bonus -= 0.25;
      } else if (hasLine && relBot > 0.82 && relH > 0.68) {
        bonus -= 0.38;
      } else if (isLikelyTopCaret) {
        bonus += topo.hTransitionsBot >= 2 || topo.topMass >= 0.28 ? 0.28 : 0.18;
      }
    } else if (ch === '+') {
      if (topo.holeCount > 0 || topo.aspectRatio < 0.6 || topo.aspectRatio > 1.55) {
        bonus -= 0.25;
      } else if (hasLine && relH < 0.32) {
        bonus -= 0.25;
      }
    } else {
      // Digits 0-9, e, E
      if (isLikelyDot || isLikelyMinus) {
        bonus -= 0.55;
      }
      if (isLikelyTopCaret) {
        bonus -= 0.34;
      }
      if (hasLine && relH < 0.38) {
        bonus -= 0.35;
      }

      // Topological invariants & aspect guards for digits
      switch (ch) {
        case '0':
          if (topo.holeCount === 1 && topo.holeVerticalPos === 'middle') bonus += 0.08;
          else if (topo.holeCount === 2) bonus -= 0.11;
          else if (topo.holeCount === 0 && bh >= 11) bonus -= 0.08;
          if (topo.aspectRatio < 0.38) bonus -= 0.14;
          break;
        case '1':
          if (topo.holeCount === 0 && topo.aspectRatio <= 0.68) bonus += 0.05;
          if (topo.holeCount >= 1) bonus -= 0.15;
          if (topo.aspectRatio > 0.82) bonus -= 0.18;
          break;
        case '2':
          if (topo.holeCount === 0) bonus += 0.04;
          else bonus -= 0.1;
          if (topo.aspectRatio < 0.38) bonus -= 0.12;
          break;
        case '3':
          if (topo.holeCount === 0 && topo.rightMass >= topo.leftMass) bonus += 0.05;
          if (topo.holeCount >= 2) bonus -= 0.12;
          if (topo.aspectRatio < 0.38) bonus -= 0.12;
          break;
        case '4':
          if (topo.holeCount <= 1) bonus += 0.03;
          else bonus -= 0.1;
          if (topo.aspectRatio < 0.42) bonus -= 0.12;
          break;
        case '5':
          if (topo.holeCount === 0) bonus += 0.05;
          else if (topo.holeCount >= 2) bonus -= 0.11;
          if (topo.aspectRatio < 0.38) bonus -= 0.12;
          break;
        case '6':
          if (topo.holeCount === 1 && topo.holeVerticalPos === 'bottom') bonus += 0.09;
          else if (topo.holeCount === 1 && topo.holeVerticalPos === 'top') bonus -= 0.11;
          else if (topo.holeCount === 0 && bh >= 12) bonus -= 0.06;
          if (topo.aspectRatio < 0.38) bonus -= 0.12;
          break;
        case '7':
          if (topo.holeCount === 0 && topo.topMass > topo.botMass * 1.1) bonus += 0.06;
          if (topo.holeCount >= 1) bonus -= 0.13;
          if (topo.aspectRatio < 0.38) bonus -= 0.12;
          break;
        case '8':
          if (topo.holeCount === 2) bonus += 0.11;
          else if (topo.holeCount === 0 && bh >= 11) bonus -= 0.11;
          if (topo.aspectRatio < 0.42) bonus -= 0.14;
          break;
        case '9':
          if (topo.holeCount === 1 && topo.holeVerticalPos === 'top') bonus += 0.09;
          else if (topo.holeCount === 1 && topo.holeVerticalPos === 'bottom') bonus -= 0.11;
          else if (topo.holeCount === 0 && bh >= 12) bonus -= 0.06;
          if (topo.aspectRatio < 0.38) bonus -= 0.12;
          break;
        case 'e':
          if (topo.holeCount === 1 && topo.holeVerticalPos === 'top') bonus += 0.04;
          else if (topo.holeCount >= 2) bonus -= 0.1;
          if (hasLine && relH > 0.92) bonus -= 0.06;
          break;
        case 'E':
          if (topo.holeCount === 0 && topo.leftMass > topo.rightMass) bonus += 0.04;
          else if (topo.holeCount >= 1) bonus -= 0.1;
          break;
      }
    }

    const score = Math.max(0, Math.min(1, ncc + bonus));
    candidates.push({ char: ch, score, ncc, topoBonus: bonus, font });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}
