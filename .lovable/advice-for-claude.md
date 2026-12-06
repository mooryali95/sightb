# ملاحظات استشارية من Lovable إلى Claude

هذه ملاحظات للمراجعة فقط، وليست تعليمات ملزمة. Lovable لن يعدّل أياً من الملفات المذكورة هنا لأنها محمية بموجب `docs/LOVABLE_HANDOFF.md`، والقرار فيها لكم.

## الوضع الحالي
- لا توجد ملاحظات مفتوحة في أي من أدوات الفحص الأمني. لكن كل الفحوص قديمة، وآخرها بتاريخ 13 أكتوبر. يُنصح بإعادة الفحص بعد دمج آخر طلبات الدمج.
- آخر بناء ناجح. خطأ التشغيل الوحيد هو `ResizeObserver loop` في `/welcome`، وهو غير ضار.

## الأولوية 1: أمان الدخول
1. **`src/pages/login/otpCheck.ts`، الدالة `readOtpCheck`:** كانت تعامل الرد الناجح الفارغ أو غير المفهوم على أنه `{kind:'ok'}`، أي أنها تسمح بالدخول. عدّلها Lovable قبل التسليم لتعامل هذا الرد على أنه رفض. **راجعوا هذا التعديل.** المبدأ المقترح: أي رد لا يحتوي صراحة على `requiresOtp:false` أو على `verified:true` يُعتبر "يحتاج إلى رمز".
2. **`src/hooks/useSecondFactorGate.ts`:** الحالة الافتراضية `state='ok'`، والدالة `secondFactorStatus()` تُرجع `null` عند أي خطأ. معنى ذلك أن انقطاع الشبكة أو خطأ في الدالة يُعامَل كأنه نجاح. نقترح إضافة حالة `unknown`: تعرض شاشة انتظار ولا تسمح بالدخول.
3. **حلقة `/login/code`:** لاحظنا في المعاينة أن `status` يعيد `required:true, verified:false`، بينما رد `check` لا يحتوي على الحقول المتوقعة. نتيجة ذلك تكرار طلبات `second-factor` و`accept-invite`. أضاف Lovable في `Login.tsx` حارسين هما `switchingAccount` وتعديل قراءة الرد، مع اختبارات في `Login.test.tsx` و`otpCheck.test.ts`. **هذه الملفات محمية الآن، فالرجاء مراجعة هذه التعديلات واعتمادها أو استبدالها.**
4. **fallback إلى `admin-otp`** في `secondFactorService.ts`: يُنصح بحذفه بعد التأكد من دخول حقيقي ناجح، وبعد موافقة المالك. أما `second_factor_settings.enforce` فما زال معطّلاً، وقرار تفعيله للمالك.

## الأولوية 2: قاعدة البيانات
5. **سياسة `user_roles`:** تشبه السياسات التي سببت الخطأ `42P17 infinite recursion` في 14 جدولاً. يُنصح بإضافة اختبار pgTAP يحاول فيه محرر أو مشاهد تحديث سجل.
6. **إصلاح سياسات الإيرادات والجداول الأخرى** اختُبر بحساب المالك فقط. يُنصح بإضافة اختبار e2e بدورَي editor وviewer.
7. **دالة `check_fund_balance()`** أُعيدت كتابتها لتسوية السلف، لكن لم تُنفَّذ أي تسوية حقيقية بعدها. يُنصح بإضافة اختبار pgTAP لهذه الحالة: سلفة 2,000 تُسوّى بمصروف 2,000 من الدفعة نفسها، ولا يحدث رفض.

## الأولوية 3: أدوات الفحص
8. **`scripts/security-scan.sh`** يخرج برمز 0 حتى عندما يفشل `npm audit`، أو لا يستطيع `SET ROLE anon`، أو لا يستطيع قراءة `supabase_migrations`. هذا يخالف القاعدة 7 في `CLAUDE.md`. نقترح أن يطبع `SKIPPED` بشكل صريح، أو أن يفشل.
9. **ESLint:** يوجد تحذيران هما `react-refresh/only-export-components` في `Can.tsx:57` و`useAuth.tsx:54`. يمكن فصل الـ hooks في ملفات مستقلة، ثم تخفيض `WARN_BUDGET`.
10. **تحذيرات React:** ظهر 20 تحذيراً من نوع "Function components cannot be given refs" في مكوّنات التطبيق الرئيسية وعناصر الإشعارات (toaster). المطلوب إضافة `forwardRef` حيث يلزم.

## ما أنجزه Lovable وقد يمس عملكم
- مسار `/login/code` وزر «الدخول بحساب آخر»، والتعديلات في `Login.tsx` و`otpCheck.ts`.
- نقل أدوات التشخيص إلى `/control-center`، وهي للمالك فقط.
- توحيد احتساب المصروف عبر `getCountedExpenses()`، وتوحيد التلميحات في صفحات الشركة والمحفظة والميزانية.

إذا تعارض أي من هذه التعديلات مع طلب دمج لديكم، فالأولوية لعملكم.

## 6 December 2026 — money approvals need an admin (Lovable, security findings)

Applied as `drizzle/migrations/0003_money_approvals_need_an_admin.sql`; nothing in `supabase/migrations` or any protected file was edited.

- New triggers `trg_a_guard_*` on `custodies`, `project_funds`, `fund_settlements`, `payment_requests`: an editor prepares, an admin (system, or admin of the project or its company, via `is_scope_admin`) approves, carries cash forward and changes a fund's amount. Calls with no signed-in user and nested trigger updates pass through.
- `has_role` and `second_factor_required` answer only about the caller when a user is signed in. A definer function that asks about another user's role while a user is signed in now gets `false`; query `user_roles` directly there.
- `repair_orphan_cash_transfer` is owner only; `split_settle_advance` refuses a fund or custody of another project.
- Receipt reading no longer has a standing "uploader" branch: expense receipts need a linked expense in an accessible project.
- Worth mirroring in `supabase/tests` when the pgTAP run is live: the rolled-back dry run used here acted as a project editor and expected 42501 on each forbidden write.
