# Must cover

<!--
What a SHIBA counselor would make sure a person knows, by topic. Each item is a short, exact statement of a rule
with its sources. It is used in two ways:

1. Carol's instructions include every item (English text), so she covers what applies, in her own words.
2. After each answer, a quick check (src/worker/agent/check.ts) picks items whose "When" clearly applies and that
   the conversation hasn't covered yet, and adds their text, exactly as written here, to the answer's
   "More detail" section with citations.

Rules for editing (volunteer advisers welcome):
- One rule per item, stated exactly: dates, windows, who it applies to. No advice that depends on the person.
- Every item needs When, Sources, EN and ES. Sources are knowledge-base source ids (the `source` table); every id
  must exist (test/must-cover.test.ts checks the format; `npm run check:sources` checks the ids against the build).
- Dollar amounts come from the facts table, written {fact_key}; they update with each data release. {year} is the
  plan year being discussed.
- Last verified: 2026-12-01 against Medicare.gov, Medicare & You, SHIBA's Oregon Guide to Medicare Insurance
  Plans 2027, and the Oregon Division of Financial Regulation.
-->

## new-to-medicare: New to Medicare, turning 65, working past 65

### nm-parts
When: The person is new to Medicare or turning 65, or asks what Medicare covers or how it works.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf
Sources (es): medicare-and-you-es
EN: Medicare has four parts. Part A is hospital insurance: hospital stays, skilled nursing care, hospice, and some home health care. Part B is medical insurance: doctors, outpatient care, tests, and equipment. Part C, Medicare Advantage, is a private plan that takes the place of Parts A and B and usually includes drug coverage. Part D is drug coverage.
ES: Medicare tiene cuatro partes. La Parte A es el seguro de hospital: hospitalizaciones, centros de enfermería especializada, cuidados paliativos (hospicio) y algunos cuidados en el hogar. La Parte B es el seguro médico: médicos, atención ambulatoria, pruebas y equipos. La Parte C, Medicare Advantage, es un plan privado que reemplaza las Partes A y B y casi siempre incluye medicamentos. La Parte D cubre los medicamentos recetados.

### nm-iep
When: The person is turning 65 (or became eligible recently) and hasn't signed up yet.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf, medicare-gov:/basics/get-started-with-medicare/sign-up/when-does-medicare-coverage-start
Sources (es): medicare-and-you-es
EN: Your Initial Enrollment Period lasts 7 months, from 3 months before your 65th birthday month through 3 months after. Premium-free Part A generally starts in your birthday month. For Part B and Part A you pay for, signing up before your birthday month starts coverage in that month. Signing up during it or in the next 3 months starts coverage the following month. A birthday on the 1st moves your eligibility month and enrollment window one month earlier.
ES: Su primera oportunidad para inscribirse, el Período de Inscripción Inicial, dura 7 meses: los 3 meses antes del mes en que cumple 65 años, ese mes y los 3 meses después. La Parte A sin prima suele comenzar el mes de su cumpleaños. Para la Parte B y la Parte A con prima, si se inscribe antes del mes de su cumpleaños, la cobertura empieza ese mes. Si se inscribe durante ese mes o en los 3 meses siguientes, empieza el mes después de inscribirse. Si su cumpleaños es el día 1, el mes en que reúne los requisitos y el período de inscripción se adelantan un mes.

### nm-signup
When: The person is turning 65 and isn't getting Social Security or Railroad Retirement benefits yet, or doesn't know how to sign up.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf, medicare-gov:/publications/11036-enroll-medicare-parta-partb.pdf
Sources (es): medicare-and-you-es, enrolling-ab-es
EN: If you already get Social Security or Railroad Retirement benefits, you're signed up for Parts A and B automatically. If not, you need to sign up yourself through Social Security: online at ssa.gov, by phone at 1-800-772-1213, or at a local office.
ES: Si ya recibe beneficios del Seguro Social o de la Junta de Retiro Ferroviario, queda inscrito en las Partes A y B automáticamente. Si no, debe inscribirse usted mismo con el Seguro Social: en línea en ssa.gov, por teléfono al 1-800-772-1213 o en una oficina local.

### nm-partb-penalty
When: The person might delay or skip Part B (no job coverage from current work, or has COBRA, retiree or Marketplace coverage), or asks about waiting to sign up.
Sources: medicare-gov:/basics/costs/medicare-costs/avoid-penalties, medicare-gov:/publications/11036-enroll-medicare-parta-partb.pdf
Sources (es): enrolling-ab-es
EN: If you don't sign up for Part B when you're first eligible and don't qualify for a Special Enrollment Period, a late penalty is added to your Part B premium: 10% for each full 12 months you could have had Part B but didn't. It usually lasts as long as you have Part B. Late sign-ups also wait for the General Enrollment Period, January 1 to March 31, and coverage starts the month after you sign up.
ES: Si no se inscribe en la Parte B cuando tiene derecho por primera vez y no califica para un Período de Inscripción Especial, se suma una multa a su prima de la Parte B: un 10% por cada período completo de 12 meses en que pudo tener la Parte B y no la tuvo. Normalmente dura mientras tenga la Parte B. Además, quien se inscribe tarde debe esperar al Período de Inscripción General, del 1 de enero al 31 de marzo, y la cobertura empieza el mes siguiente a la inscripción.

### nm-working
When: The person or their spouse is still working past 65 and has health coverage from that job.
Sources: medicare-gov:/basics/get-started-with-medicare/medicare-basics/working-past-65, medicare-gov:/health-drug-plans/coordination/who-pays-first, shiba-guide-2027
Sources (es): shiba-guide-2026-es, other-insurance-es
EN: With health coverage from your own or your spouse's current job, you can usually wait to sign up for Part B without a penalty. You then have 8 months to sign up, starting when the job or the coverage ends, whichever comes first. If the employer has fewer than 20 employees, Medicare usually pays first, so you may need Part B right away. Ask the employer's benefits office how their plan works with Medicare.
ES: Si tiene seguro médico por su trabajo actual o el de su cónyuge, normalmente puede esperar para inscribirse en la Parte B sin multa. Después tiene 8 meses para inscribirse, a partir de cuando termine el empleo o la cobertura, lo que ocurra primero. Si el empleador tiene menos de 20 empleados, Medicare normalmente paga primero, así que quizás necesite la Parte B de inmediato. Pregunte a la oficina de beneficios de su empleador cómo funciona su plan con Medicare.

### nm-parta-only
When: Someone turning 65 with current job coverage is deciding whether to take Part A while delaying Part B.
Sources: medicare-gov:/basics/get-started-with-medicare/sign-up/ready-to-sign-up-for-part-a-part-b, medicare-gov:/basics/get-started-with-medicare/medicare-basics/working-past-65, medicare-gov:/publications/10050-medicare-and-you.pdf
Sources (es): medicare-gov-es:/basics/get-started-with-medicare/sign-up/ready-to-sign-up-for-part-a-part-b, medicare-and-you-es
EN: If your job coverage lets you wait on Part B and you qualify for premium-free Part A, you can ask Social Security to sign you up for Part A alone. If you want to keep contributing to a Health Savings Account, even Part A alone ends that option when coverage starts.
ES: Si su seguro del trabajo le permite esperar para inscribirse en la Parte B y tiene derecho a la Parte A sin prima, puede pedir al Seguro Social que le inscriba solo en la Parte A. Si desea seguir aportando a una cuenta de ahorros para la salud, incluso tener solo la Parte A le impide hacer aportes desde que empieza la cobertura.

### nm-partd-creditable
When: The person might be without Medicare drug coverage for a while: working past 65, delaying, leaving a plan, or having no drug coverage.
Sources: medicare-gov:/health-drug-plans/part-d/basics/costs, medicare-gov:/publications/11109-your-guide-to-medicare-prescription-drug-coverage.pdf, shiba-guide-2027
Sources (es): partd-guide-es
EN: To avoid a Part D late penalty, don't go 63 days or more in a row without Medicare drug coverage or other "creditable" drug coverage (coverage at least as good as Medicare's). Employer and union plans send a letter saying whether their drug coverage is creditable; keep it. The penalty is added to your drug plan premium, generally for as long as you have Medicare drug coverage.
ES: Para evitar la multa por inscripción tardía en la Parte D, no pase 63 días seguidos o más sin cobertura de medicamentos de Medicare u otra cobertura "acreditable" (al menos tan buena como la de Medicare). Los planes de empleadores y sindicatos envían una carta que dice si su cobertura de medicamentos es acreditable; guárdela. La multa se suma a la prima de su plan de medicamentos, generalmente mientras tenga cobertura de medicamentos de Medicare.

### nm-hsa
When: The person or their spouse has a Health Savings Account (HSA) and is working past 65.
Sources: medicare-gov:/basics/get-started-with-medicare/medicare-basics/working-past-65, medicare-gov:/publications/10050-medicare-and-you.pdf
Sources (es): medicare-and-you-es
EN: Once any part of Medicare starts, neither you nor your employer can contribute to your Health Savings Account (HSA). Make your last contribution for the month before coverage begins. If you apply after 65, premium-free Part A can start up to 6 months before you apply for Medicare or Social Security, but no earlier than your first eligible month. Count those months too, to avoid a tax penalty. Your HSA administrator or a tax adviser can help.
ES: Desde el mes en que comienza cualquier parte de Medicare, ni usted ni su empleador pueden aportar a su cuenta de ahorros para la salud (HSA). El último aporte debe corresponder al mes anterior al inicio de la cobertura. Si presenta su solicitud después de los 65 años, la Parte A sin prima puede empezar hasta 6 meses antes de solicitar Medicare o el Seguro Social, pero nunca antes del primer mes en que reunía los requisitos. Cuente también esos meses para evitar una multa de impuestos. El administrador de su HSA o un asesor de impuestos puede ayudarle.

### nm-marketplace
When: The person has a Marketplace (HealthCare.gov) plan and is becoming eligible for Medicare.
Sources: medicare-gov:/publications/02110-choosing-a-medigap-policy.pdf, medicare-gov:/publications/02179-how-medicare-works-with-other-insurance.pdf
Sources (es): other-insurance-es
EN: Once you can get premium-free Part A, you no longer qualify for savings on Marketplace premiums, and if you keep getting them you may have to pay some back at tax time. Waiting to sign up for Medicare because you have a Marketplace plan can mean a late penalty later. Plan to end the Marketplace plan when Medicare starts, so there's no gap.
ES: Cuando puede obtener la Parte A sin prima, ya no califica para ahorros en las primas del Mercado de Seguros, y si los sigue recibiendo es posible que tenga que devolver parte al declarar impuestos. Esperar para inscribirse en Medicare por tener un plan del Mercado puede causar una multa más adelante. Planee cancelar el plan del Mercado cuando empiece Medicare, para no quedarse sin cobertura.

### nm-medigap-oep
When: The person is new to Medicare and considering Original Medicare, or asks when to buy Medigap.
Sources: medicare-gov:/basics/get-started-with-medicare/get-more-coverage/buying-a-medigap-policy, shiba-guide-2027
Sources (es): medigap-guide-es
EN: The best time to buy a Medigap (Medicare Supplement) policy is your Medigap Open Enrollment Period: the 6 months starting when you're 65 or older and your Part B begins. During that time companies can't turn you down or charge more because of your health. After it ends, they often can.
ES: El mejor momento para comprar una póliza Medigap (seguro suplementario de Medicare) es su Período de Inscripción Abierta de Medigap: los 6 meses a partir de que tenga 65 años o más y empiece su Parte B. Durante ese tiempo las compañías no pueden rechazarle ni cobrarle más por su salud. Después, muchas veces sí pueden.

## enrollment-periods: When people can change coverage

### ep-aep
When: The person wants to change or compare plans, or asks when they can change.
Sources: medicare-gov:/basics/get-started-with-medicare/get-more-coverage/joining-a-plan, medicare-gov:/publications/10050-medicare-and-you.pdf
Sources (es): medicare-and-you-es
EN: During Open Enrollment, October 15 to December 7, anyone with Medicare can join, switch, or drop a Medicare Advantage plan or a drug plan. Changes start January 1.
ES: Durante la Inscripción Abierta, del 15 de octubre al 7 de diciembre, cualquier persona con Medicare puede inscribirse en un plan Medicare Advantage o de medicamentos, cambiarlo o dejarlo. Los cambios empiezan el 1 de enero.

### ep-maoep
When: The person is in a Medicare Advantage plan and wants to change or leave it.
Sources: medicare-gov:/basics/get-started-with-medicare/get-more-coverage/joining-a-plan, shiba-guide-2027
Sources (es): medicare-and-you-es
EN: If you're in a Medicare Advantage plan, you also get one change from January 1 to March 31: switch to another Medicare Advantage plan, or go back to Original Medicare and join a separate drug plan. The change starts the first of the month after the plan gets your request.
ES: Si tiene un plan Medicare Advantage, también puede hacer un cambio del 1 de enero al 31 de marzo: pasarse a otro plan Medicare Advantage, o volver a Medicare Original e inscribirse en un plan de medicamentos aparte. El cambio empieza el primer día del mes después de que el plan reciba su solicitud.

### ep-nonrenewal
When: The person's Medicare Advantage or drug plan is leaving Medicare or not renewing.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf, medicare-gov:/basics/get-started-with-medicare/get-more-coverage/joining-a-plan/special-enrollment-periods, medicare-gov:/basics/costs/help/drug-costs
Sources (es): medicare-and-you-es, medicare-gov-es:/basics/costs/help/drug-costs
EN: If your plan ends December 31, you can choose a replacement during Open Enrollment or from December 8 through February. If your Medicare Advantage plan ends and you don't join another, you'll have Original Medicare on January 1. If your drug coverage ends too, arrange Part D or other creditable drug coverage to avoid a gap and a possible late penalty. If you get Extra Help, check Medicare's letter about replacement drug coverage.
ES: Si su plan termina el 31 de diciembre, puede elegir otro durante la Inscripción Abierta o desde el 8 de diciembre hasta el fin de febrero. Si termina su plan Medicare Advantage y no se inscribe en otro, tendrá Medicare Original el 1 de enero. Si también pierde la cobertura de medicamentos, consiga la Parte D u otra cobertura acreditable para evitar un período sin cobertura y una posible multa por inscripción tardía. Si recibe Ayuda Adicional, consulte la carta de Medicare sobre su nueva cobertura de medicamentos.

### ep-monthly-change
When: The person has Medicaid (OHP) or Extra Help and wants to change drug coverage outside Open Enrollment.
Sources: medicare-gov:/basics/costs/help/drug-costs
Sources (es): medicare-gov-es:/basics/costs/help/drug-costs
EN: If you have Medicaid (the Oregon Health Plan) or Extra Help, you may be able to change your drug coverage once a month.
ES: Si tiene Medicaid (el Plan de Salud de Oregon) o Ayuda Adicional, es posible que pueda cambiar su cobertura de medicamentos una vez al mes.

## medigap: Original Medicare and Medigap

### mg-fills-gaps
When: The person is considering Original Medicare or comparing it with Medicare Advantage, or asks what they'd pay with Original Medicare.
Sources: medicare-gov:/basics/get-started-with-medicare/get-more-coverage/your-coverage-options/compare-original-medicare-medicare-advantage, medicare-gov:/publications/10116-your-medicare-benefits.pdf, medicare-gov:/health-drug-plans/medigap/basics/how-medigap-works, medicare-gov:/publications/11109-your-guide-to-medicare-prescription-drug-coverage.pdf
Sources (es): medicare-and-you-es, partd-guide-es
EN: Original Medicare has no yearly limit on what you pay. For most Part B care you pay 20% after the deductible. A Medigap policy helps pay those costs and works with any doctor or hospital in the U.S. that takes Medicare. New Medigap policies don't cover prescriptions. To keep drug coverage, get a separate Part D plan unless you have other creditable drug coverage (coverage at least as good as Medicare's).
ES: Medicare Original no tiene un límite anual de lo que usted paga. Por la mayoría de la atención de la Parte B paga el 20% después del deducible. Una póliza Medigap ayuda a pagar esos costos y sirve con cualquier médico u hospital de Estados Unidos que acepte Medicare. Las pólizas nuevas de Medigap no cubren medicamentos recetados. Para mantener esa cobertura, inscríbase en un plan aparte de la Parte D, salvo que tenga otra cobertura de medicamentos acreditable (al menos tan buena como la de Medicare).

### mg-service-estimate
When: Someone wants their own dollar cost for specific care under Original Medicare and the Medicare-approved amounts for the services are unknown.
Sources: medicare-gov:/basics/costs/medicare-costs
Sources (es): medicare-and-you-es
EN: For most Part B services, your share after the deductible is 20% of the Medicare-approved amount, before any supplemental coverage pays. Without that amount for each service, I can't calculate your share in dollars. Ask the provider's billing office for an estimate of your share, including any separate bills.
ES: Para la mayoría de los servicios de la Parte B, su parte después del deducible anual es el 20% del monto aprobado por Medicare, antes de que pague su seguro suplementario, si lo tiene. Sin ese monto para cada servicio, no puedo calcular su parte en dólares. Pida a la oficina de facturación del proveedor una estimación de lo que pagaría, incluidas las facturas que le llegarían por separado.

### mg-underwriting
When: The person is considering buying Medigap now or later, including when Carol suggests it as a way to pay for care.
Sources: shiba-guide-2027, medicare-gov:/basics/get-started-with-medicare/get-more-coverage/buying-a-medigap-policy
Sources (es): medigap-guide-es
EN: Outside your Medigap Open Enrollment Period and guaranteed-issue situations, Medigap companies in Oregon can ask health questions, charge more, or turn you down. If you're leaving Medicare Advantage, confirm acceptance and the Medigap start date before switching.
ES: Fuera de su Período de Inscripción Abierta de Medigap y de las situaciones de emisión garantizada, las compañías de Medigap en Oregon pueden hacerle preguntas sobre su salud, cobrarle más o rechazar su solicitud. Si va a dejar Medicare Advantage, confirme que le aceptaron y cuándo comienza Medigap antes de hacer el cambio.

### mg-birthday
When: The person asks about Oregon's birthday rule or about switching from one Medigap policy to another.
Sources: dfr-birthday-rule, shiba-guide-2027
Sources (es): shiba-guide-2026-es, dfr-birthday-rule
EN: Oregon's birthday rule: if you already have a Medigap policy, each year from 30 days before your birthday through 30 days after, you can switch to a Medigap policy with the same or fewer benefits, with the same company or a different one, without health questions. It doesn't help someone without Medigap, such as a person leaving Medicare Advantage.
ES: La regla del cumpleaños de Oregon: si ya tiene una póliza Medigap, cada año desde 30 días antes de su cumpleaños hasta 30 días después puede cambiarse a una póliza Medigap con los mismos beneficios o menos, con la misma compañía u otra, sin preguntas de salud. No ayuda a quien no tiene Medigap, como una persona que deja Medicare Advantage.

### mg-trial
When: The person joined Medicare Advantage within about the last year and wants to go back to Original Medicare, or dropped Medigap to try Medicare Advantage.
Sources: medicare-gov:/health-drug-plans/medigap/basics/how-medigap-works, medicare-gov:/publications/10050-medicare-and-you.pdf, shiba-guide-2027
Sources (es): medicare-and-you-es
EN: Trial right: if you dropped a Medigap policy to join Medicare Advantage for the first time, or joined Medicare Advantage when you first got Medicare at 65, you can switch back to Original Medicare within the first 12 months and buy a Medigap policy without health questions.
ES: Derecho de prueba: si dejó una póliza Medigap para inscribirse en Medicare Advantage por primera vez, o se inscribió en Medicare Advantage cuando obtuvo Medicare a los 65 años, puede volver a Medicare Original dentro de los primeros 12 meses y comprar una póliza Medigap sin preguntas de salud.

### mg-gi-63
When: The person is losing coverage: retiree coverage, Medicaid or QMB, or a Medicare Advantage plan that is leaving or whose area they're moving out of.
Sources: shiba-guide-2027
Sources (es): shiba-guide-2026-es
EN: When you lose certain coverage, such as retiree coverage, Medicaid or QMB, or a Medicare Advantage plan that leaves or that you move away from, you generally have 63 days to buy a Medigap policy without health questions (guaranteed issue).
ES: Cuando pierde cierta cobertura, como la de jubilado, Medicaid o QMB, o un plan Medicare Advantage que se retira o de cuya zona se muda, generalmente tiene 63 días para comprar una póliza Medigap sin preguntas de salud (emisión garantizada).

## help-paying: Extra Help, Medicare Savings Programs, OHP

### hp-medicare-ohp
When: Someone with Medicare and OHP asks how they work together or whether to join a special needs plan. Explain full benefits conditionally if their level is unknown.
Sources: medicare-gov:/basics/costs/help/medicaid, shiba-guide-2027
Sources (es): medicare-gov-es:/basics/costs/help/medicaid, shiba-guide-2026-es
EN: If you have Medicare and full Oregon Health Plan (OHP) benefits, Medicare generally pays first for care it covers. OHP pays after Medicare and any other insurance. It may help with your share of the bill and cover some services Medicare doesn't cover.
ES: Si tiene Medicare y los beneficios completos del Plan de Salud de Oregon (OHP), por lo general Medicare paga primero por la atención que cubre. OHP paga después de Medicare y de cualquier otro seguro. Puede ayudar a pagar su parte de la factura y cubrir algunos servicios que Medicare no cubre.

### hp-extra-help
When: The person's income may be limited, drug costs are a concern, or Extra Help comes up.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf, shiba-guide-2027
Sources (es): medicare-and-you-es, help-costs-es
EN: Extra Help lowers Medicare drug plan premiums, deductibles, and copays. People with Medicaid (OHP), SSI, or a Medicare Savings Program get it automatically. Others can apply for free at any time at ssa.gov/extrahelp or through Social Security at 1-800-772-1213. SHIBA (800-722-4134) or Oregon Medicare Savings Connect (855-447-0155) can help you apply.
ES: La Ayuda Adicional reduce las primas, los deducibles y los copagos de los planes de medicamentos de Medicare. Quienes tienen Medicaid (OHP), SSI o un Programa de Ahorros de Medicare la reciben automáticamente. Los demás pueden solicitarla gratis en cualquier momento en ssa.gov/extrahelp o con el Seguro Social al 1-800-772-1213. SHIBA (800-722-4134) u Oregon Medicare Savings Connect (855-447-0155) pueden ayudarle a solicitarla.

### hp-msp
When: The person's income may be limited and Medicare premiums or costs are a concern.
Sources: shiba-guide-2027, medicare-gov:/basics/costs/help/medicare-savings-programs
Sources (es): medicare-gov-es:/basics/costs/help/medicare-savings-programs
EN: Medicare Savings Programs can pay the Part B premium, and the QMB program also pays Medicare deductibles, coinsurance, and copays. Oregon's programs have no asset test. To apply, contact ODHS Aging and People with Disabilities at 800-282-8096 or a local office; SHIBA (800-722-4134) can help.
ES: Los Programas de Ahorros de Medicare pueden pagar la prima de la Parte B, y el programa QMB también paga los deducibles, el coseguro y los copagos de Medicare. En Oregon estos programas no tienen límite de bienes. Para solicitarlos, comuníquese con el programa de Personas Mayores y Personas con Discapacidades de ODHS al 800-282-8096 o con una oficina local; SHIBA (800-722-4134) puede ayudarle.

### hp-qmb-billing
When: The person has QMB or may qualify for it, or was billed for Medicare costs while on QMB or OHP.
Sources: medicare-gov:/basics/costs/help/medicare-savings-programs
Sources (es): medicare-gov-es:/basics/costs/help/medicare-savings-programs
EN: With QMB, Medicare providers aren't allowed to bill you for services and items Medicare covers, including deductibles, coinsurance, and copays. If you get a bill, show the provider your QMB letter or card.
ES: Con QMB, los proveedores de Medicare no pueden cobrarle por servicios y artículos que Medicare cubre, incluidos los deducibles, el coseguro y los copagos. Si recibe una factura, muestre al proveedor su carta o tarjeta de QMB.

## drugs: Prescription drugs

### dr-oop-cap
When: The person's drug costs are high or they ask what they'll pay for drugs over a year.
Sources: medicare-gov:/basics/costs/medicare-costs
Sources (es): medicare-gov-es:/health-drug-plans/part-d/basics/costs
EN: Medicare drug coverage has a yearly cap: once your spending on covered drugs plus qualifying payments made for you, such as Extra Help, reach {part_d_oop_threshold} in {year}, you pay nothing more for covered drugs for the rest of that year.
ES: La cobertura de medicamentos de Medicare tiene un límite anual: cuando sus gastos en medicamentos cubiertos, sumados a los pagos que cuentan hechos en su nombre, como los de Ayuda Adicional, llegan a {part_d_oop_threshold} en {year}, no paga nada más por medicamentos cubiertos el resto de ese año.

### dr-payment-plan
When: The person's drug costs are high, especially early in the year, or they have trouble paying at the pharmacy.
Sources: medicare-gov:/prescription-payment-plan/before-payment-option, medicare-gov:/basics/costs/help/drug-costs
Sources (es): medicare-gov-es:/basics/costs/help/drug-costs
EN: The Medicare Prescription Payment Plan lets you pay your drug costs in monthly bills through the year instead of all at once at the pharmacy. It doesn't lower the total. Ask your drug plan to sign up.
ES: El Plan de Pagos de Medicamentos Recetados de Medicare le permite pagar sus medicamentos en facturas mensuales durante el año, en vez de todo de una vez en la farmacia. No reduce el total. Pida a su plan de medicamentos que le inscriba.

### dr-pharmacy
When: The person is comparing drug costs between plans or asks how to pay less for drugs.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf, medicare-gov:/basics/costs/help/drug-costs
Sources (es): medicare-and-you-es
EN: What you pay can depend on the pharmacy. Many plans charge less at "preferred" pharmacies, and mail order or a 90-day supply is often cheaper. Confirm totals with Medicare's Plan Finder or SHIBA before you decide.
ES: Lo que paga puede depender de la farmacia. Muchos planes cobran menos en farmacias "preferidas", y el pedido por correo o un suministro de 90 días suele ser más barato. Confirme los totales con el Buscador de Planes de Medicare o con SHIBA antes de decidir.

### dr-insulin
When: The person uses insulin.
Sources: medicare-gov:/publications/10050-medicare-and-you.pdf
Sources (es): medicare-and-you-es
EN: You pay no more than {insulin_monthly_cap} for a month's supply of each covered insulin.
ES: No paga más de {insulin_monthly_cap} por el suministro de un mes de cada insulina cubierta.

## notices-appeals: Denials and appeals

### ap-appeal
When: The person was denied coverage or payment by a Medicare Advantage or drug plan, or asks how to appeal.
Sources: medicare-gov:/providers-services/claims-appeals-complaints/appeals/medicare-health-plans, medicare-gov:/providers-services/claims-appeals-complaints/appeals/drug-plans
Sources (es): appeals-es
EN: You can appeal. Ask your plan within 65 days of the date on the denial notice, following the steps in that notice. If waiting could seriously harm your health, ask for a fast decision. SHIBA (800-722-4134) can help.
ES: Puede apelar. Pídaselo a su plan dentro de los 65 días después de la fecha del aviso de denegación, siguiendo los pasos de ese aviso. Si esperar podría dañar gravemente su salud, pida una decisión rápida. SHIBA (800-722-4134) puede ayudarle.

## providers: Doctors and networks

### pr-network
When: The person wants to keep a doctor, hospital, or specialist with a Medicare Advantage plan, or asks whether a provider is in a plan's network.
Sources: medicare-gov:/publications/11941-understanding-your-medicare-advantage-plans-provider-network.pdf, medicare-gov:/health-drug-plans/health-plans/your-health-plan-options/HMO, medicare-gov:/publications/10050-medicare-and-you.pdf
Sources (es): ma-guide-es
EN: Look the doctor up in the plan's provider directory, on the plan's website. Directories can be out of date, and doctors can join or leave a network during the year, so before choosing, also call the plan's member services and the doctor's office to ask, "Are you in the network for [exact plan name] in [year]?" HMO plans generally cover only in-network care, except emergencies, out-of-area urgent care and temporary out-of-area dialysis. PPO plans also cover out-of-network care, usually at a higher cost.
ES: Busque al médico en el directorio de proveedores del plan, en el sitio web del plan. Los directorios pueden estar desactualizados, y los médicos pueden entrar o salir de la red durante el año, así que antes de elegir llame también al servicio de atención a miembros del plan y al consultorio y pregunte: "¿Están en la red del [nombre exacto del plan] para [año]?". Los planes HMO generalmente solo cubren atención dentro de la red, salvo emergencias, atención urgente fuera de la zona y diálisis temporal fuera de la zona. Los planes PPO también cubren atención fuera de la red, normalmente a un costo mayor.

### pr-rural
When: The person lives in a rural area or travels to another town for specialists or a hospital, and is considering a Medicare Advantage plan.
Sources: medicare-gov:/publications/11941-understanding-your-medicare-advantage-plans-provider-network.pdf
Sources (es): ma-guide-es
EN: Before choosing a Medicare Advantage plan, check that every doctor you use is in its network, including specialists and the hospital in the town you travel to. Ask the plan what happens if you need a covered treatment that isn't available from a network provider.
ES: Antes de elegir un plan Medicare Advantage, verifique que todos sus médicos estén en la red, incluidos los especialistas y el hospital de la ciudad a la que viaja. Pregúntele al plan qué pasa si necesita un tratamiento cubierto que ningún proveedor de la red ofrece.

### pr-original-any
When: The person compares Original Medicare with Medicare Advantage, travels, or sees doctors in other areas.
Sources: medicare-gov:/basics/get-started-with-medicare/get-more-coverage/your-coverage-options/compare-original-medicare-medicare-advantage
Sources (es): medicare-and-you-es
EN: With Original Medicare, you can see any doctor or hospital that accepts Medicare anywhere in the United States. There is no network.
ES: Con Medicare Original puede ir a cualquier médico u hospital que acepte Medicare en todo Estados Unidos. No hay red.

## other-coverage: Medicare with other coverage

### oc-retiree
When: The person has employer, union, or retiree coverage and is thinking about joining a Medicare Advantage or drug plan.
Sources: medicare-gov:/health-drug-plans/health-plans/your-health-plan-options, medicare-gov:/publications/11109-your-guide-to-medicare-prescription-drug-coverage.pdf
Sources (es): partd-guide-es
EN: Joining a Medicare Advantage or drug plan can end employer, union, or retiree coverage, sometimes also for your spouse and dependents, and you may not be able to get it back. Check with the benefits administrator before you change anything.
ES: Inscribirse en un plan Medicare Advantage o de medicamentos puede terminar la cobertura de su empleador, sindicato o jubilación, a veces también para su cónyuge y dependientes, y quizás no pueda recuperarla. Consulte con el administrador de beneficios antes de cambiar algo.

### oc-cobra
When: The person has COBRA or is considering it while becoming eligible for Medicare.
Sources: medicare-gov:/basics/get-started-with-medicare/sign-up/when-does-medicare-coverage-start, medicare-gov:/basics/get-started-with-medicare/medicare-basics/working-past-65
Sources (es): enrolling-ab-es
EN: COBRA isn't coverage from current work. It doesn't let you wait to sign up for Part B without a penalty, and your 8-month window to sign up starts when the job ends, even if you choose COBRA.
ES: COBRA no es cobertura de un trabajo actual. No le permite esperar para inscribirse en la Parte B sin multa, y sus 8 meses para inscribirse empiezan cuando termina el empleo, aunque elija COBRA.
