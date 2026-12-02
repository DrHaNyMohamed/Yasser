# إنشاء ملف Microsoft Access (.accdb) من بيانات السيرفر.
# يعمل على ويندوز فقط، ويحتاج "Microsoft Access Database Engine" (ACE) بنفس نوع PowerShell (64-bit أو 32-bit).
# الاستخدام:
#   .\build-access.ps1 -Server http://localhost:3000 -Password كلمة_المرور
# الملف الناتج يُستبدل في كل مرة (نسخة جديدة كاملة من قاعدة السيرفر). السيرفر هو المصدر الأصلي للبيانات.
param(
  [string]$Server = 'http://localhost:3000',
  [string]$Password = '',
  [string]$Out = (Join-Path $PSScriptRoot 'HOTZZZ.accdb')
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$headers = @{}
if ($Password) { $headers['x-auth'] = $Password }
Write-Host "تحميل البيانات من $Server ..."
$data = Invoke-RestMethod -Uri "$Server/api/export/all.json" -Headers $headers

# اسم الجدول = @( @(اسم العمود, نوع Access, الحد الأقصى للنص) ... )
$schema = [ordered]@{
  products = @(
    @('handle','TEXT',255), @('title','TEXT',255), @('vendor','TEXT',255), @('category','TEXT',255), @('type','TEXT',255),
    @('tags','MEMO',0), @('status','TEXT',50), @('published','YESNO',0), @('gift_card','YESNO',0), @('egypt','YESNO',0),
    @('opt1','TEXT',100), @('o1link','TEXT',255), @('body','MEMO',0), @('metas','MEMO',0), @('images','MEMO',0), @('ord','LONG',0))
  variants = @(
    @('id','LONG',0), @('handle','TEXT',255), @('idx','LONG',0), @('option1','TEXT',100), @('sku','TEXT',100), @('barcode','TEXT',50),
    @('qty','LONG',0), @('price','DOUBLE',0), @('compare','DOUBLE',0), @('cost','DOUBLE',0), @('grams','DOUBLE',0),
    @('ship','YESNO',0), @('tax','YESNO',0))
  invoices = @(
    @('id','TEXT',30), @('inv_no','LONG',0), @('status','TEXT',20), @('customer_name','TEXT',255), @('customer_phone','TEXT',50),
    @('method','TEXT',30), @('note','MEMO',0), @('subtotal','DOUBLE',0), @('discount','DOUBLE',0), @('shipping','DOUBLE',0),
    @('total','DOUBLE',0), @('received','DOUBLE',0), @('at_local','DATETIME',0), @('cancelled_local','DATETIME',0))
  invoice_items = @(
    @('id','LONG',0), @('invoice_id','TEXT',30), @('idx','LONG',0), @('handle','TEXT',255), @('title','TEXT',255), @('option1','TEXT',100),
    @('sku','TEXT',100), @('barcode','TEXT',50), @('qty','LONG',0), @('price','DOUBLE',0), @('cost','DOUBLE',0))
  stock_movements = @(
    @('id','LONG',0), @('at_local','DATETIME',0), @('handle','TEXT',255), @('idx','LONG',0), @('sku','TEXT',100), @('barcode','TEXT',50),
    @('delta','LONG',0), @('reason','TEXT',30), @('ref','TEXT',30))
}
$primaryKey = @{ products='handle'; variants='id'; invoices='id'; invoice_items='id'; stock_movements='id' }

if (Test-Path $Out) { Remove-Item $Out -Force }
$conn = "Provider=Microsoft.ACE.OLEDB.12.0;Data Source=$Out"
$cat = New-Object -ComObject ADOX.Catalog
$cat.Create($conn) | Out-Null
$cn = New-Object -ComObject ADODB.Connection
$cn.Open($conn)

function Esc([string]$s) { $s.Replace("'", "''") }
function Lit($v, $type, $len) {
  if ($null -eq $v -or "$v" -eq '') { return 'NULL' }
  switch ($type) {
    'TEXT'     { $t = "$v"; if ($t.Length -gt $len) { $t = $t.Substring(0, $len) }; return "'" + (Esc $t) + "'" }
    'MEMO'     { return "'" + (Esc "$v") + "'" }
    'LONG'     { return ([int64]$v).ToString([Globalization.CultureInfo]::InvariantCulture) }
    'DOUBLE'   { return ([double]$v).ToString([Globalization.CultureInfo]::InvariantCulture) }
    'YESNO'    { if ($v -eq $true -or "$v" -eq '1' -or "$v" -eq 'True') { return 'True' } else { return 'False' } }
    'DATETIME' { return '#' + ([datetime]::Parse("$v")).ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture) + '#' }
  }
}

foreach ($t in $schema.Keys) {
  $cols = $schema[$t]
  $defs = @()
  foreach ($c in $cols) {
    $ty = switch ($c[1]) { 'TEXT' { "TEXT($($c[2]))" } 'MEMO' { 'MEMO' } default { $c[1] } }
    $pk = if ($c[0] -eq $primaryKey[$t]) { " CONSTRAINT pk_$t PRIMARY KEY" } else { '' }
    $defs += "[$($c[0])] $ty$pk"
  }
  $cn.Execute("CREATE TABLE [$t] ($($defs -join ', '))") | Out-Null
  $names = ($cols | ForEach-Object { "[$($_[0])]" }) -join ', '
  $n = 0
  foreach ($row in $data.$t) {
    $vals = @()
    foreach ($c in $cols) { $vals += (Lit $row.($c[0]) $c[1] $c[2]) }
    $cn.Execute("INSERT INTO [$t] ($names) VALUES ($($vals -join ', '))") | Out-Null
    $n++
  }
  Write-Host ("  {0,-16} {1} صف" -f $t, $n)
}
$cn.Close()
Write-Host "تم إنشاء الملف: $Out"
