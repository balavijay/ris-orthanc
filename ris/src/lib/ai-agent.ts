import type Database from 'better-sqlite3';
import { nowIso } from './date-utils';
import { writeAuditLog } from './db';
import type {
  AiDraft,
  AiFinding,
  AiSeverity,
  Patient,
  RadiologyOrder,
} from './types';

export const AI_MODEL_NAME = 'PersistAI RadAssist · simulated v0.2';

type FindingSpec = [text: string, conf: number];
type RuleSpec = [
  pattern: RegExp,
  abnormalFindings: FindingSpec[],
  impression: string,
  critical?: boolean,
  recommendation?: string,
];

interface KbEntry {
  normal: FindingSpec[];
  normalImpression: string;
  normalRecommendation: string;
  rules: RuleSpec[];
}

const KB_BY_CODE: Record<string, KbEntry> = {
  // CR 71045: XR Chest Single View Portable
  '71045': {
    normal: [
      ['Lungs are expanded without focal airspace consolidation', 93],
      ['No pneumothorax or large pleural effusion identified', 94],
      ['Cardiomediastinal silhouette is stable for portable AP projection', 90],
      ['Support lines and tubes, if present, are in satisfactory position', 91],
    ],
    normalImpression:
      'No acute cardiopulmonary process identified on single-view portable chest radiograph.',
    normalRecommendation: 'Routine clinical correlation.',
    rules: [
      [
        /central line|picc|catheter|tube/i,
        [
          ['Right internal jugular central venous catheter tip projects near the cavoatrial junction', 86],
          ['No apical pneumothorax detected post-procedure', 91],
        ],
        'Central venous catheter tip appropriately positioned at the cavoatrial junction without post-procedural pneumothorax.',
        false,
        'Proceed with line use per clinical protocol; compare with prior if available.',
      ],
      [
        /shortness of breath|dyspnea|sob|post-procedure/i,
        [
          ['Small right apical pleural air lucency suspicious for small post-procedure pneumothorax', 71],
          ['Mild bibasilar subsegmental atelectasis', 78],
        ],
        'Small right apical pneumothorax cannot be excluded; correlate urgently with oxygenation and clinical exam.',
        true,
        'Urgent bedside clinical assessment and repeat expiratory chest radiograph or thoracic surgery review.',
      ],
    ],
  },

  // DX 71046 / XR-CHEST-2V: XR Chest 2 Views
  '71046': {
    normal: [
      ['Lungs are clear without focal consolidation', 95],
      ['No pleural effusion or pneumothorax', 94],
      ['Cardiomediastinal silhouette within normal limits', 92],
      ['No acute osseous abnormality of the visualised thorax', 90],
    ],
    normalImpression: 'Unremarkable 2-view chest radiograph. No acute cardiopulmonary disease.',
    normalRecommendation: 'Routine clinical follow-up as indicated.',
    rules: [
      [
        /cough|fever|pneumonia|infect/i,
        [
          ['Patchy airspace opacity in the right lower zone, suggestive of consolidation', 78],
          ['No large parapneumonic pleural effusion', 84],
        ],
        'Right lower zone consolidation, likely infective pneumonia. Follow-up radiograph after treatment advised.',
        false,
        'Correlate with inflammatory markers/sputum culture; consider repeat chest radiograph in 6 weeks to confirm resolution.',
      ],
      [
        /breath|effusion|dyspnea/i,
        [
          ['Blunting of the left costophrenic angle, suggesting a small pleural effusion', 72],
          ['Mild prominence of upper lobe pulmonary vasculature', 64],
        ],
        'Small left pleural effusion with possible early pulmonary venous congestion.',
        false,
        'Correlate with BNP and clinical volume status; consider lateral decubitus view or chest CT if persistent.',
      ],
      [
        /chest pain|trauma/i,
        [['No pneumothorax or widened mediastinum identified on available views', 88]],
        'No acute cardiopulmonary abnormality to account for chest pain; clinical correlation advised.',
        false,
        'Correlate with ECG and troponin; consider CT angiography if high clinical suspicion.',
      ],
    ],
  },

  // DX 73030: XR Shoulder
  '73030': {
    normal: [
      ['Glenohumeral and acromioclavicular joints are well aligned', 93],
      ['No acute fracture, dislocation, or osseous lesion', 91],
      ['Subacromial space is preserved without gross calcific tendinitis', 87],
    ],
    normalImpression: 'No acute osseous abnormality of the shoulder.',
    normalRecommendation: 'If symptoms persist, consider shoulder ultrasound or MRI for rotator cuff evaluation.',
    rules: [
      [
        /impingement|range of motion|pain|rotator/i,
        [
          ['Mild acromioclavicular joint osteoarthritis with small inferior osteophyte', 82],
          ['Subtle sclerosis along the greater tuberosity consistent with chronic impingement', 76],
        ],
        'Mild AC joint degenerative changes and greater tuberosity sclerosis compatible with subacromial impingement.',
        false,
        'Orthopedic/physiotherapy correlation; consider MRI shoulder without contrast if full-thickness cuff tear is suspected.',
      ],
    ],
  },

  // CT 70450: CT Head/Brain w/o Contrast
  '70450': {
    normal: [
      ['No acute intracranial hemorrhage, extra-axial collection, or midline shift', 95],
      ['Gray-white matter differentiation is preserved without acute territorial infarct', 92],
      ['Ventricles, basal cisterns, and calvarium are unremarkable', 93],
    ],
    normalImpression: 'No acute intracranial hemorrhage or acute territorial infarct on non-contrast head CT.',
    normalRecommendation: 'Routine neurological observation; MRI brain if clinical deficit persists.',
    rules: [
      [
        /hemorrhage|trauma|bleed|fall|headache/i,
        [
          ['Small hyperdense extra-axial collection along the left frontoparietal convexity (≈ 6 mm), suspicious for acute subdural hematoma', 73],
          ['Minimal local sulcal effacement without significant midline shift', 79],
        ],
        'CRITICAL FINDING: Small acute left frontoparietal subdural hematoma without significant midline shift.',
        true,
        'Immediate neurosurgical consultation and direct verbal notification to ordering/ED physician.',
      ],
    ],
  },

  // CT 71260: CT Chest Angiography w/ Contrast
  '71260': {
    normal: [
      ['Main, lobar, and segmental pulmonary arteries opacify normally without filling defect', 93],
      ['Thoracic aorta is normal in caliber without dissection flap', 94],
      ['Lungs and pleural spaces demonstrate no acute consolidation or effusion', 90],
    ],
    normalImpression: 'No CT angiographic evidence of acute pulmonary embolism.',
    normalRecommendation: 'Correlate clinically for alternative causes of dyspnea.',
    rules: [
      [
        /embolism|pe|dyspnea|shortness|hypox/i,
        [
          ['Intraluminal filling defect within the right interlobar and segmental lower lobe pulmonary arteries', 79],
          ['Mild right ventricular strain with flattening of the interventricular septum', 71],
        ],
        'CRITICAL FINDING: Acute right-sided lobar and segmental pulmonary embolism with mild RV strain.',
        true,
        'Immediate physician notification and urgent anticoagulation / pulmonary embolism response team evaluation.',
      ],
    ],
  },

  // CT 74177 / CT-ABDPEL-C: CT Abdomen & Pelvis w/ Contrast
  '74177': {
    normal: [
      ['Liver, spleen, pancreas, kidneys, and adrenals are unremarkable', 93],
      ['No free intraperitoneal air or abnormal fluid collection', 95],
      ['Bowel loops and appendix are normal in calibre', 90],
    ],
    normalImpression: 'No acute intra-abdominal or pelvic abnormality.',
    normalRecommendation: 'Routine clinical correlation.',
    rules: [
      [
        /appendic|right lower quadrant|rlq|lower abdominal/i,
        [
          ['Dilated fluid-filled appendix (≈ 9.5 mm) with wall hyperemia and periappendiceal fat stranding', 81],
          ['No discrete periappendiceal abscess or extraluminal air', 76],
        ],
        'Findings consistent with acute uncomplicated appendicitis.',
        true,
        'Urgent surgical consultation and direct notification of the referring/ED clinician.',
      ],
      [
        /infection|fever|abscess/i,
        [
          ['Rim-enhancing fluid collection in the right paracolic gutter (≈ 4 × 3 cm)', 69],
          ['Adjacent mesenteric fat stranding', 77],
        ],
        'Right paracolic collection suspicious for abscess; correlate clinically and consider drainage.',
        true,
        'Prompt surgical and interventional radiology consultation.',
      ],
    ],
  },

  // MR 70553 / MR-BRAIN-WWO: MRI Brain w/ and w/o Contrast
  '70553': {
    normal: [
      ['No restricted diffusion to suggest acute territorial infarct', 94],
      ['No abnormal parenchymal or leptomeningeal enhancement', 91],
      ['Ventricles and sulci are normal for age without midline shift', 93],
    ],
    normalImpression: 'Unremarkable MRI brain with and without contrast. No acute intracranial abnormality.',
    normalRecommendation: 'Routine outpatient neurology/primary care follow-up.',
    rules: [
      [
        /seizure/i,
        [
          ['Increased T2/FLAIR signal and mild volume loss of the left hippocampus', 69],
        ],
        'Findings may represent left mesial temporal sclerosis; correlate with EEG.',
        false,
        'Neurology follow-up and correlation with EEG findings.',
      ],
      [
        /neurological|demyelinat|weakness/i,
        [
          ['Multiple periventricular T2/FLAIR white-matter hyperintensities perpendicular to the ventricles', 74],
          ['One lesion demonstrates faint post-contrast enhancement', 64],
        ],
        'White-matter lesions suggestive of demyelinating disease with possible active lesion.',
        false,
        'Urgent neurology referral and CSF/evoked-potential correlation.',
      ],
      [
        /headache|aura|dizziness|focal/i,
        [
          ['Scattered punctate bifrontal T2/FLAIR white-matter hyperintensities likely chronic microvascular or migraine-related', 81],
          ['No acute infarct, intracranial mass, or abnormal enhancement', 90],
        ],
        'Nonspecific punctate white-matter hyperintensities compatible with migraine/chronic microvascular changes; no acute intracranial pathology.',
        false,
        'Clinical correlation with headache history; no emergent neurosurgical intervention indicated.',
      ],
    ],
  },

  // MR 72148 / MR-LSPINE-NC: MRI Lumbar Spine w/o Contrast
  '72148': {
    normal: [
      ['Vertebral body heights and alignment are maintained without acute compression', 94],
      ['Conus medullaris terminates normally at L1 without cord signal abnormality', 95],
      ['No high-grade central spinal canal stenosis', 90],
    ],
    normalImpression: 'Unremarkable lumbar spine MRI without acute disc herniation or canal stenosis.',
    normalRecommendation: 'Conservative management and physical therapy correlation.',
    rules: [
      [
        /radiat|radiculopathy|numbness|leg|sciatica/i,
        [
          ['L4–L5 left posterolateral disc protrusion contacting the traversing left L5 nerve root', 78],
          ['Mild left lateral recess narrowing at L4–L5', 73],
        ],
        'L4–L5 disc protrusion with left L5 nerve root contact, concordant with left lower extremity radiculopathy.',
        false,
        'Spine/neurosurgery or pain management correlation; consider targeted epidural steroid injection if refractory.',
      ],
      [
        /scoliosis|back pain/i,
        [
          ['Mild dextroconvex lumbar curvature with disc desiccation at L4–L5 and L5–S1', 83],
          ['Mild bilateral facet arthropathy without significant central canal stenosis', 86],
        ],
        'Mild lumbar scoliosis and multilevel degenerative disc disease without high-grade canal stenosis.',
        false,
        'Orthopedic/physiotherapy correlation and posture/core strengthening regimen.',
      ],
    ],
  },

  // MR 73221: MRI Upper Extremity Joint w/o Contrast
  '73221': {
    normal: [
      ['Rotator cuff tendons are intact without full-thickness tear', 91],
      ['Glenohumeral articular cartilage and labrum are preserved', 89],
      ['No significant glenohumeral joint effusion', 92],
    ],
    normalImpression: 'No full-thickness rotator cuff tear or acute osseous injury.',
    normalRecommendation: 'Conservative orthopedic/physical therapy management.',
    rules: [
      [
        /rotator cuff|tear|shoulder|pain/i,
        [
          ['Partial-thickness articular-sided tear of the distal supraspinatus tendon (≈ 6 mm) with mild tendinosis', 77],
          ['Small subacromial-subdeltoid bursal fluid collection', 83],
        ],
        'Partial-thickness distal supraspinatus tendon tear with subacromial-subdeltoid bursitis.',
        false,
        'Orthopedic shoulder specialist follow-up to guide physiotherapy vs. arthroscopic repair.',
      ],
    ],
  },

  // MR 73721: MRI Knee w/o Contrast
  '73721': {
    normal: [
      ['Anterior and posterior cruciate ligaments are intact', 93],
      ['Medial and lateral menisci demonstrate normal morphology without tear', 90],
      ['No bone marrow edema or occult fracture', 92],
    ],
    normalImpression: 'Unremarkable knee MRI without meniscal or ligamentous tear.',
    normalRecommendation: 'Routine orthopedic follow-up.',
    rules: [
      [
        /meniscus|twisting|effusion|sports|injury|pain/i,
        [
          ['Horizontal oblique tear involving the posterior horn of the medial meniscus', 80],
          ['Moderate suprapatellar joint effusion and medial collateral ligament sprain (Grade I)', 84],
        ],
        'Posterior horn medial meniscus tear with moderate joint effusion and low-grade MCL sprain.',
        false,
        'Orthopedic sports medicine consultation for management options.',
      ],
    ],
  },

  // US 76705: US Abdomen Limited (RUQ)
  '76705': {
    normal: [
      ['Liver demonstrates homogeneous echogenicity without focal mass', 92],
      ['Gallbladder is well distended without wall thickening or pericholecystic fluid', 91],
      ['Common bile duct measures within normal limits (< 6 mm)', 93],
    ],
    normalImpression: 'Normal right upper quadrant ultrasound; no cholelithiasis or biliary dilatation.',
    normalRecommendation: 'Clinical correlation; consider HIDA or CT if biliary colic persists.',
    rules: [
      [
        /cholelithiasis|ruq|right upper quadrant|pain/i,
        [
          ['Multiple mobile echogenic gallstones with posterior acoustic shadowing', 84],
          ['Mild gallbladder wall thickening (≈ 3.8 mm) with borderline sonographic Murphy sign', 72],
        ],
        'Cholelithiasis with mild gallbladder wall thickening; correlate clinically for acute vs. chronic cholecystitis.',
        false,
        'Surgical consultation and liver function panel correlation.',
      ],
    ],
  },

  // US 76536: US Soft Tissues of Head and Neck
  '76536': {
    normal: [
      ['Thyroid gland is normal in size and homogeneous in echotexture', 92],
      ['No suspicious cervical lymphadenopathy identified', 90],
    ],
    normalImpression: 'Unremarkable soft-tissue ultrasound of the head and neck.',
    normalRecommendation: 'Routine clinical follow-up.',
    rules: [
      [
        /thyroid|nodule|palpable/i,
        [
          ['Solid hypoechoic nodule in the right thyroid lobe measuring 1.4 × 1.1 cm (TI-RADS 4)', 78],
          ['No pathologic cervical lymphadenopathy identified', 88],
        ],
        '1.4 cm solid hypoechoic right thyroid nodule (ACR TI-RADS 4); correlates with palpable abnormality.',
        false,
        'Correlate with TSH/thyroid function tests and consider ultrasound-guided fine-needle aspiration (FNA) per TI-RADS criteria.',
      ],
    ],
  },

  // MG 77067: Screening Mammography Bilateral 3D
  '77067': {
    normal: [
      ['Bilateral breast parenchyma shows scattered fibroglandular densities (BI-RADS Density B)', 93],
      ['No suspicious mass, architectural distortion, or grouped microcalcifications', 95],
      ['Axillary regions are unremarkable bilaterally', 92],
    ],
    normalImpression: 'BI-RADS Category 1: Negative bilateral 3D screening mammogram.',
    normalRecommendation: 'Continue annual routine screening mammography.',
    rules: [
      [
        /screening|routine|annual/i,
        [
          ['Focal asymmetry in the upper outer quadrant of the left breast on tomosynthesis slices', 69],
          ['No suspicious microcalcifications identified', 89],
        ],
        'BI-RADS Category 0: Incomplete — focal asymmetry in the left upper outer quadrant requiring diagnostic recall.',
        false,
        'Recall patient for diagnostic spot-compression mammography and targeted left breast ultrasound.',
      ],
    ],
  },

  // PT 78815: PET/CT Skull Base to Mid-Thigh
  '78815': {
    normal: [
      ['Physiologic FDG biodistribution throughout brain, myocardium, liver, and urinary tract', 93],
      ['No hypermetabolic lymphadenopathy or focal visceral FDG-avid lesion', 91],
      ['Visualized osseous structures demonstrate normal tracer uptake', 92],
    ],
    normalImpression: 'No FDG-avid residual or metastatic malignancy identified from skull base to mid-thigh.',
    normalRecommendation: 'Routine oncology surveillance per protocol.',
    rules: [
      [
        /restaging|lung|carcinoma|staging|metabolic|oncology/i,
        [
          ['Hypermetabolic right upper lobe pulmonary nodule (≈ 2.1 cm, SUVmax 7.4)', 77],
          ['Mildly FDG-avid ipsilateral right hilar lymph node (SUVmax 4.1); no distant osseous or hepatic metastasis', 72],
        ],
        'FDG-avid right upper lobe lesion with ipsilateral hilar nodal uptake consistent with metabolically active neoplasm/restaging disease.',
        false,
        'Multidisciplinary thoracic oncology tumor board correlation and comparison with prior PET/CT.',
      ],
    ],
  },
};

// Modality-level fallback KB so every modality (MR, CT, US, CR, DX, MG, PT) works for arbitrary orders
const KB_BY_MODALITY: Record<string, KbEntry> = {
  MR: KB_BY_CODE['70553'],
  CT: KB_BY_CODE['74177'],
  US: KB_BY_CODE['76705'],
  CR: KB_BY_CODE['71045'],
  DX: KB_BY_CODE['71046'],
  MG: KB_BY_CODE['77067'],
  PT: KB_BY_CODE['78815'],
};

function fnv1aHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed: number): () => number {
  let x = seed || 1;
  return () => {
    x = Math.imul(x ^ (x >>> 15), 2246822507) ^ Math.imul(x ^ (x >>> 13), 3266489909);
    x >>>= 0;
    return x / 4294967296;
  };
}

function computeAge(dob: string | null | undefined): string {
  if (!dob) return 'Adult';
  const parsed = new Date(dob);
  if (Number.isNaN(parsed.getTime())) return 'Adult';
  const years = Math.floor((Date.now() - parsed.getTime()) / 31557600000);
  return years >= 0 && years < 130 ? `${years}-year-old` : 'Adult';
}

export interface SimulatedAiResult {
  model: string;
  source: 'simulated' | 'external';
  overall_confidence: number;
  severity: AiSeverity;
  severity_reason: string;
  critical_flag: boolean;
  findings: AiFinding[];
  impression: string;
  summary: string;
  recommendation: string;
}

export function simulateAiProvisionalReport(
  order: RadiologyOrder,
  patient: Partial<Patient> | null
): SimulatedAiResult {
  const seedKey = `${order.accession_number}:${order.record_id}`;
  const rng = makeRng(fnv1aHash(seedKey));
  const jitter = (conf: number) =>
    Math.max(52, Math.min(98, Math.round(conf + (rng() * 8 - 4))));

  const procCode = (order.requested_procedure_code || '').trim();
  const modality = (order.modality || 'CT').trim().toUpperCase();
  const kb =
    KB_BY_CODE[procCode] ||
    KB_BY_MODALITY[modality] || {
      normal: [
        [
          `No acute abnormality identified on ${order.requested_procedure_description}`,
          88,
        ],
      ],
      normalImpression: `Unremarkable ${order.requested_procedure_description}.`,
      normalRecommendation: 'Routine clinical correlation.',
      rules: [],
    };

  const indication = order.clinical_indication || 'Diagnostic evaluation';
  const matchedRule = kb.rules.find((r) => r[0].test(indication)) || null;
  // Deterministic abnormal trigger (~78% when rule matches, or 100% for STAT orders with matched rule)
  const isAbnormal = Boolean(
    matchedRule && (order.priority === 'STAT' || rng() < 0.78)
  );

  const findings: AiFinding[] = [];
  if (isAbnormal && matchedRule) {
    for (const [text, conf] of matchedRule[1]) {
      findings.push({ text, conf: jitter(conf), type: 'abnormal' });
    }
  }
  for (const [text, conf] of kb.normal) {
    if (!isAbnormal || rng() < 0.75) {
      findings.push({ text, conf: jitter(conf), type: 'normal' });
    }
  }
  if (findings.length === 0) {
    findings.push({
      text: `Visualized structures on ${order.requested_procedure_description} appear unremarkable`,
      conf: jitter(88),
      type: 'normal',
    });
  }

  const avgConf =
    findings.reduce((sum, f) => sum + f.conf, 0) / findings.length;
  const overallConfidence = Math.max(
    50,
    Math.min(98, Math.round(avgConf - (isAbnormal ? 3 : 0)))
  );

  const impression =
    isAbnormal && matchedRule ? matchedRule[2] : kb.normalImpression;
  const criticalFlag = Boolean(isAbnormal && matchedRule && matchedRule[3]);
  const recommendation =
    isAbnormal && matchedRule && matchedRule[4]
      ? matchedRule[4]
      : kb.normalRecommendation;

  let severity: AiSeverity = 'Low';
  let severityReason =
    'Provisional assessment indicates no acute or critical imaging abnormality.';

  if (criticalFlag) {
    severity = 'Critical';
    severityReason = `Critical/emergent finding flagged (${impression.slice(0, 110)}) requiring immediate radiologist verification and clinician notification.`;
  } else if (isAbnormal && (order.priority === 'STAT' || order.priority === 'Urgent')) {
    severity = 'High';
    severityReason = `${order.priority} priority exam with notable provisional abnormality matching clinical indication (${indication}).`;
  } else if (isAbnormal) {
    severity = 'Moderate';
    severityReason = `Actionable non-emergent abnormality detected relevant to ${indication.toLowerCase()}.`;
  }

  const ageLabel = computeAge(patient?.date_of_birth);
  const sexLabel =
    patient?.administrative_sex === 'F'
      ? 'female'
      : patient?.administrative_sex === 'M'
        ? 'male'
        : 'patient';
  const abnormalList = findings.filter((f) => f.type === 'abnormal');

  const allergyNote =
    order.allergy_status &&
    !/^(nkda|none|no known)/i.test(order.allergy_status.trim())
      ? ` Safety alert: allergy status "${order.allergy_status}"${order.contrast_planned === 'Y' ? ' with planned contrast' : ''}.`
      : order.contrast_planned === 'Y' &&
          order.contrast_reaction_history &&
          !/^(none|no|n\/a)/i.test(order.contrast_reaction_history.trim())
        ? ` Safety alert: prior contrast reaction (${order.contrast_reaction_history}).`
        : '';

  const summary =
    `${ageLabel} ${sexLabel} referred for ${order.requested_procedure_description.toLowerCase()} (${indication.toLowerCase()}). ` +
    (abnormalList.length > 0
      ? `PersistAI flagged ${abnormalList.length} notable finding${abnormalList.length > 1 ? 's' : ''}: ${abnormalList
          .map((f) => f.text.charAt(0).toLowerCase() + f.text.slice(1))
          .join('; ')}. `
      : 'No notable abnormality was flagged; provisional draft describes an unremarkable study. ') +
    `Overall confidence ${overallConfidence}% (${overallConfidence >= 85 ? 'High' : overallConfidence >= 70 ? 'Moderate' : 'Low'}).` +
    (criticalFlag
      ? ' CRITICAL PRIORITY: Expedite radiologist read and clinician callback.'
      : '') +
    allergyNote +
    ' Radiologist verification required prior to final sign-off.';

  return {
    model: AI_MODEL_NAME,
    source: 'simulated',
    overall_confidence: overallConfidence,
    severity,
    severity_reason: severityReason,
    critical_flag: criticalFlag,
    findings,
    impression,
    summary,
    recommendation,
  };
}

function normalizeSeverity(val: unknown, critical: boolean): AiSeverity {
  if (critical) return 'Critical';
  const s = String(val || '').trim().toLowerCase();
  if (s === 'critical') return 'Critical';
  if (s === 'high') return 'High';
  if (s === 'moderate' || s === 'medium') return 'Moderate';
  return 'Low';
}

export async function runAiAgentForOrder(
  db: Database.Database,
  order: RadiologyOrder,
  patient: Partial<Patient> | null
): Promise<SimulatedAiResult> {
  const settingRow = db
    .prepare("SELECT value FROM app_settings WHERE key = 'ai_endpoint_url' LIMIT 1")
    .get() as { value: string } | undefined;

  const endpointUrl = settingRow?.value?.trim();
  if (endpointUrl) {
    try {
      const ageNum = patient?.date_of_birth
        ? Math.floor(
            (Date.now() - new Date(patient.date_of_birth).getTime()) /
              31557600000
          )
        : null;
      const resp = await fetch(endpointUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accession: order.accession_number,
          mrn: order.mrn,
          studyUid: order.study_instance_uid,
          modality: order.modality,
          procedure: order.requested_procedure_description,
          indication: order.clinical_indication,
          age: ageNum,
          sex: patient?.administrative_sex ?? null,
        }),
        signal: AbortSignal.timeout(4000),
      });

      if (resp.ok) {
        const data = (await resp.json()) as Record<string, unknown>;
        if (Array.isArray(data.findings) && typeof data.impression === 'string') {
          const findings: AiFinding[] = data.findings.map((item) => {
            const f = item as Record<string, unknown>;
            const rawConf = Number(f.confidence ?? f.conf ?? 80);
            const conf = Math.round(rawConf > 1 ? rawConf : rawConf * 100);
            return {
              text: String(f.text || ''),
              conf: Math.max(0, Math.min(100, conf)),
              type: f.type === 'normal' ? 'normal' : 'abnormal',
            };
          });
          const rawOverall = Number(data.overall_confidence ?? 80);
          const overall = Math.max(
            0,
            Math.min(100, Math.round(rawOverall > 1 ? rawOverall : rawOverall * 100))
          );
          const criticalFlag = Boolean(data.critical ?? data.critical_flag);
          const severity = normalizeSeverity(data.severity, criticalFlag);

          return {
            model:
              typeof data.model === 'string' && data.model.trim()
                ? data.model.trim()
                : 'External AI Agent',
            source: 'external',
            overall_confidence: overall,
            severity,
            severity_reason:
              typeof data.severity_reason === 'string' && data.severity_reason
                ? data.severity_reason
                : `External AI agent classified severity as ${severity}.`,
            critical_flag: criticalFlag,
            findings,
            impression: data.impression,
            summary:
              typeof data.summary === 'string' && data.summary
                ? data.summary
                : data.impression,
            recommendation:
              typeof data.recommendation === 'string' && data.recommendation
                ? data.recommendation
                : 'Radiologist verification required prior to final sign-off.',
          };
        }
      }
    } catch {
      // Graceful fallback to simulated PersistAI RadAssist
    }
  }

  return simulateAiProvisionalReport(order, patient);
}

export interface RawAiDraftRow {
  id: number;
  record_id: string;
  accession_number: string;
  study_instance_uid: string | null;
  model: string;
  source: string;
  overall_confidence: number;
  severity: string;
  severity_reason: string;
  critical_flag: number;
  findings_json: string;
  impression: string;
  summary: string;
  recommendation: string;
  used_in_report: number;
  generated_by: string | null;
  created_at: string;
}

export function hydrateAiDraftRow(row: RawAiDraftRow): AiDraft {
  let findings: AiFinding[] = [];
  try {
    const parsed = JSON.parse(row.findings_json);
    if (Array.isArray(parsed)) {
      findings = parsed;
    }
  } catch {
    findings = [];
  }
  return {
    ...row,
    findings,
  };
}

export async function generateAndSaveAiDraft(
  db: Database.Database,
  order: RadiologyOrder,
  patient: Partial<Patient> | null,
  options: { actorUsername?: string | null } = {}
): Promise<AiDraft> {
  const result = await runAiAgentForOrder(db, order, patient);
  const createdAt = nowIso();
  const findingsJson = JSON.stringify(result.findings);

  db.prepare(
    `INSERT INTO ai_drafts (
      record_id, accession_number, study_instance_uid, model, source,
      overall_confidence, severity, severity_reason, critical_flag,
      findings_json, impression, summary, recommendation, used_in_report,
      generated_by, created_at
    ) VALUES (
      @record_id, @accession_number, @study_instance_uid, @model, @source,
      @overall_confidence, @severity, @severity_reason, @critical_flag,
      @findings_json, @impression, @summary, @recommendation, 0,
      @generated_by, @created_at
    )
    ON CONFLICT(record_id) DO UPDATE SET
      accession_number = excluded.accession_number,
      study_instance_uid = excluded.study_instance_uid,
      model = excluded.model,
      source = excluded.source,
      overall_confidence = excluded.overall_confidence,
      severity = excluded.severity,
      severity_reason = excluded.severity_reason,
      critical_flag = excluded.critical_flag,
      findings_json = excluded.findings_json,
      impression = excluded.impression,
      summary = excluded.summary,
      recommendation = excluded.recommendation,
      used_in_report = 0,
      generated_by = excluded.generated_by,
      created_at = excluded.created_at`
  ).run({
    record_id: order.record_id,
    accession_number: order.accession_number,
    study_instance_uid: order.study_instance_uid ?? null,
    model: result.model,
    source: result.source,
    overall_confidence: result.overall_confidence,
    severity: result.severity,
    severity_reason: result.severity_reason,
    critical_flag: result.critical_flag ? 1 : 0,
    findings_json: findingsJson,
    impression: result.impression,
    summary: result.summary,
    recommendation: result.recommendation,
    generated_by: options.actorUsername ?? 'system',
    created_at: createdAt,
  });

  writeAuditLog(db, {
    event_type: 'AI_DRAFT_GENERATED',
    actor_username: options.actorUsername ?? 'system',
    record_id: order.record_id,
    accession_number: order.accession_number,
    study_instance_uid: order.study_instance_uid,
    details: `${result.model} (${result.source}) generated draft for ${order.accession_number}: confidence=${result.overall_confidence}%, severity=${result.severity}`,
  });

  const saved = db
    .prepare('SELECT * FROM ai_drafts WHERE record_id = ? LIMIT 1')
    .get(order.record_id) as RawAiDraftRow;

  return hydrateAiDraftRow(saved);
}
