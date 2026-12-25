{{- define "aion.labels" -}}
app.kubernetes.io/name: aion
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- define "aion.image" -}}
{{ required "image.repository is required" .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end }}
{{- define "aion.env" -}}
- { name: AION_PUBLIC_URL, value: {{ required "publicUrl is required" .Values.publicUrl | quote }} }
- { name: AION_AUTH_MODE, value: {{ .Values.auth.mode | quote }} }
{{- if eq .Values.auth.mode "oidc" }}
- { name: AION_OIDC_ISSUER, value: {{ required "auth.oidc.issuer is required" .Values.auth.oidc.issuer | quote }} }
- { name: AION_OIDC_CLIENT_ID, value: {{ required "auth.oidc.clientId is required" .Values.auth.oidc.clientId | quote }} }
{{- end }}
{{- if .Values.trustProxy }}
- { name: AION_TRUST_PROXY, value: {{ .Values.trustProxy | quote }} }
{{- end }}
{{- end }}
{{- define "aion.pod" -}}
automountServiceAccountToken: false
securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: RuntimeDefault } }
{{- with .Values.imagePullSecrets }}
imagePullSecrets: {{ toYaml . | nindent 2 }}
{{- end }}
{{- end }}
{{- define "aion.container" -}}
image: {{ include "aion.image" . | quote }}
imagePullPolicy: {{ .Values.image.pullPolicy }}
securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }
envFrom: [{ secretRef: { name: {{ .Values.existingSecret }} } }]
env: {{ include "aion.env" . | nindent 2 }}
{{- end }}
