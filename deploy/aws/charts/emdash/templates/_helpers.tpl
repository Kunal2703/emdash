{{- define "emdash.name" -}}
{{- default "emdash" .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "emdash.labels" -}}
app.kubernetes.io/name: {{ include "emdash.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "emdash.selectorLabels" -}}
app.kubernetes.io/name: {{ include "emdash.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "emdash.s3endpoint" -}}
{{- if .Values.s3.endpoint -}}
{{ .Values.s3.endpoint }}
{{- else -}}
https://s3.{{ .Values.aws.region }}.amazonaws.com
{{- end -}}
{{- end -}}
