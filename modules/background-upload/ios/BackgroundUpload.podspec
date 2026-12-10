Pod::Spec.new do |s|
  s.name           = 'BackgroundUpload'
  s.version        = '1.0.0'
  s.summary        = 'Keeps a post upload running in the background on iOS 26+.'
  s.description    = 'Local Expo module wrapping BGContinuedProcessingTask for the upload job.'
  s.author         = 'SkateHive'
  s.homepage       = 'https://skatehive.app'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.swift_version  = '5.4'

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
