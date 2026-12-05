param([Parameter(ValueFromRemainingArguments=$true)][string[]]$cmd)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class Cred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment; public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
  public static string Ler(string alvo) { IntPtr p; if (!CredRead(alvo, 1, 0, out p)) return null; var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL)); var b = new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return System.Text.Encoding.UTF8.GetString(b); }
}
'@
$v = [Cred]::Ler('Supabase CLI:supabase')
if (-not $v) { Write-Output 'TOKEN AUSENTE'; exit 1 }
if ($v.StartsWith('go-keyring-base64:')) { $v = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($v.Substring(18))) }
$env:SUPABASE_ACCESS_TOKEN = $v
& $cmd[0] $cmd[1..($cmd.Length-1)]
